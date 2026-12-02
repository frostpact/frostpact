import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { PermissionView } from '../../core/gateway/types.ts';
import { asIdentityId, PORTAL_TOKEN, type IdentityId, type Person } from '../../core/identity/types.ts';
import { ApiError } from '../../core/web/errors.ts';
import { viewerOf } from '../bridge/access.ts';
import { canCloseTicket, canHandleTicket } from '../tickets/access.ts';
import { ticketNumber } from '../tickets/render.ts';
import type { OpenInput, TicketForm, TicketRow } from '../tickets/types.ts';
import type {
  OpenTicketBody,
  OpenTicketResult,
  PortalChannel,
  PortalTicket,
  PortalTicketForm,
  PortalTicketList,
  PortalTicketRole,
  PortalTicketSummary,
} from './api/types.ts';
import type { PortalPerson } from './auth/portalAuth.ts';
import type { PortalDeps, PortalTicketsParts } from './deps.ts';
import type { PeoplePicks } from './people.ts';
import { bellText, cachedName } from './push/excerpt.ts';
import type { ChatServices } from './routes/services.ts';
import { assertCanWrite, writeBlockedUntil } from './silence.ts';
import { portalStrings } from './strings.ts';

const CLOSED_DAYS = 30;
const DAY_MS = 86_400_000;
/** Between two tickets opened from the portal by the same person, of any type: as two suggestions. */
export const PORTAL_TICKET_INTERVAL_MS = 10 * 60_000;
const forbidden = () => new ApiError(403, 'forbidden', portalStrings.forbidden);

/**
 * A portal token typed in a field (`<portal:uuid>`) loses its uuid, as #bot-log masks it (AuditLog.notify): the fields
 * and the reason go to Discord on the card and in the transcript, where `plain()` and the guards of the gateway leave a
 * token as it is, and no reader may turn it into a name.
 */
const masked = (text: string): string => text.replace(PORTAL_TOKEN, '<portal:…>');

export interface PortalTicketsDeps {
  deps: PortalDeps;
  parts: PortalTicketsParts;
  chat: ChatServices;
  picks: PeoplePicks;
}

function summary(
  t: TicketRow,
  role: PortalTicketRole,
  tags: ReadonlyMap<number, string>,
  unread: number,
): PortalTicketSummary {
  return {
    id: String(t.id),
    number: ticketNumber(t.id),
    type: t.type,
    status: t.status,
    allianceTag: t.allianceId === null ? null : (tags.get(t.allianceId) ?? null),
    role,
    claimed: t.claimedBy !== null,
    createdAt: t.createdAt.toISOString(),
    closedAt: t.closedAt?.toISOString() ?? null,
    unread,
  };
}

/** The tickets of the portal: the services of the bot, the conversation through the bridge. */
export class PortalTickets {
  private readonly d: PortalTicketsDeps;

  constructor(d: PortalTicketsDeps) {
    this.d = d;
  }

  /**
   * How the person reaches a ticket not closed yet, or null: its author; added (without Discord the row is
   * the access, with Discord the overwrite, as on Discord); its staff through the permissions of the channel.
   */
  private role(
    view: PermissionView,
    who: PortalPerson,
    t: TicketRow,
    added: ReadonlySet<number>,
  ): PortalTicketRole | null {
    if (t.authorId === who.person.id) return 'author';
    const sees = this.d.chat.bridge.access.canView(view, viewerOf(who), t.channelId);
    // Its staff first: a member of the staff who was also added handles the ticket (Claim, Add user).
    if (sees && canHandleTicket(who.actor, t)) return 'staff';
    if (added.has(t.id) && (who.person.discordUserId === null || sees)) return 'added';
    return sees ? 'staff' : null;
  }

  /**
   * The name of a person as the portal gives it: the server name from the cache of the gateway (no request to
   * Discord), the nickname of the main account, or "Portal member".
   */
  private async nameOf(id: IdentityId): Promise<string> {
    const { identities, members, gateway } = this.d.deps;
    const person = await identities.person(id);
    const info = person?.discordUserId ? gateway().cachedMember(person.discordUserId) : null;
    return info?.displayName ?? (await members.mainAccount(id))?.nickname ?? portalStrings.portalMember;
  }

  private async tags(rows: readonly TicketRow[]): Promise<Map<number, string>> {
    const ids = [...new Set(rows.flatMap((t) => (t.allianceId === null ? [] : [t.allianceId])))];
    const found = await Promise.all(ids.map((id) => this.d.deps.alliances.findById(id)));
    return new Map(found.flatMap((a) => (a ? [[a.id, a.tag] as const] : [])));
  }

  async list(who: PortalPerson): Promise<PortalTicketList> {
    const { parts, chat, deps } = this.d;
    const me = who.person.id;
    const now = deps.now();
    const [view, open, added, closed, until] = await Promise.all([
      deps.gateway().permissionView(),
      parts.repo.notClosed(),
      parts.participants.openTicketIdsOf(me),
      parts.repo.closedOf(me, new Date(now.getTime() - CLOSED_DAYS * DAY_MS)),
      writeBlockedUntil(deps.db, viewerOf(who), now),
    ]);
    const addedSet = new Set(added);
    const mine = open.flatMap((t) => {
      const role = this.role(view, who, t, addedSet);
      return role === null ? [] : [{ t, role }];
    });
    const linked = mine.filter(({ t }) => chat.bridge.linked.has(t.channelId)).map(({ t }) => t.channelId);
    const [unread, tags] = await Promise.all([
      chat.bridge.repo.unread(me, linked),
      // The alliances of the tickets the person sees only.
      this.tags([...mine.map(({ t }) => t), ...closed]),
    ]);
    const openTypes = new Set(open.filter((t) => t.authorId === me).map((t) => t.type));
    return {
      tickets: [
        ...mine.map(({ t, role }) => summary(t, role, tags, unread.get(t.channelId)?.unread ?? 0)),
        ...closed.map((t) => summary(t, 'author', tags, 0)),
      ],
      // A silence stops a new ticket; one open ticket per type.
      canOpen: until !== null ? [] : (['support', 'report'] as const).filter((type) => !openTypes.has(type)),
    };
  }

  /**
   * The ticket and how the person reaches it, for its page and for every action on it. The same reads, together,
   * whether the ticket exists or not; then the same 403 for a ticket that does not exist and for one the person does
   * not reach (IDOR): an action tells no more than the page.
   */
  private async reach(
    who: PortalPerson,
    id: number,
  ): Promise<{ t: TicketRow; role: PortalTicketRole; view: PermissionView }> {
    const { parts, deps } = this.d;
    const [t, view, added] = await Promise.all([
      parts.repo.get(id),
      deps.gateway().permissionView(),
      parts.participants.openTicketIdsOf(who.person.id),
    ]);
    if (!t) throw forbidden();
    if (t.status === 'closed') {
      // A closed ticket has no channel any more: only its author sees it, with the reason.
      if (t.authorId !== who.person.id) throw forbidden();
      return { t, role: 'author', view };
    }
    const role = this.role(view, who, t, new Set(added));
    if (role === null) throw forbidden();
    return { t, role, view };
  }

  async get(who: PortalPerson, id: number): Promise<PortalTicket> {
    const { chat } = this.d;
    const { t, role, view } = await this.reach(who, id);
    if (t.status === 'closed') return this.detail(who, t, role, null);
    // Its channel joins the portal now if it is not there yet, at most every LINK_RETRY_MS after a failure.
    const { links, linked } = chat.bridge;
    if (!linked.has(t.channelId)) {
      try {
        await links.linkTicket(t.channelId);
      } catch (err) {
        // As the POST: the page comes without its conversation, the next visit tries again.
        this.d.deps.logger.warn({ err, channelId: t.channelId }, 'portal tickets: could not link a ticket');
      }
    }
    return this.detail(who, t, role, await chat.reader.place(viewerOf(who), t.channelId, view));
  }

  /**
   * The person of a token of the search, read again now: the token does not expire and is not bound to
   * the session. A member of the server, or an approved member of the portal without Discord; anyone else, or a token
   * that does not open, is `people.gone`, and nothing of the reference leaves this method in an answer.
   */
  private async pick(token: string): Promise<{ discordUserId: string } | { identityId: IdentityId }> {
    const { picks, deps } = this.d;
    const ref = picks.open(token);
    const gone = () => new UserFacingError(portalStrings.personGone, { key: ERROR_KEYS.personGone });
    if (ref === null) throw gone();
    if (ref.kind === 'discord') {
      const m = deps.gateway().cachedMember(ref.id);
      // A bot is never picked (the search skips it): one more line of defence.
      if (!m || m.bot) throw gone();
      return { discordUserId: ref.id };
    }
    const [person, member] = await Promise.all([deps.identities.person(ref.id), deps.members.get(ref.id)]);
    // Who linked Discord since the search is a member of the server now: a new search gives that token.
    if (!person || person.discordUserId !== null || member?.status !== 'approved') throw gone();
    return { identityId: ref.id };
  }

  /** A ticket of the portal (support or report), its channel already in the portal when the answer comes. */
  async open(who: PortalPerson, body: OpenTicketBody): Promise<OpenTicketResult> {
    const { parts, chat, deps } = this.d;
    const now = deps.now();
    // A silence or a timeout stops a new ticket too.
    await assertCanWrite(deps.db, viewerOf(who), now);
    let input: OpenInput;
    if (body.type === 'support') {
      input = { type: 'support', topic: masked(body.topic), description: masked(body.description) };
    } else {
      const ref = await this.pick(body.person);
      const what = masked(body.what);
      input =
        'identityId' in ref
          ? { type: 'report', reportedUserId: null, reportedIdentityId: ref.identityId, what }
          : { type: 'report', reportedUserId: ref.discordUserId, what };
    }
    const ticket = await parts.service.open(who.actor, input, now, {
      minIntervalMs: PORTAL_TICKET_INTERVAL_MS,
    });
    // The person goes to the page of the ticket at once: its channel is in the portal before the answer.
    // A link that fails leaves the ticket as it is; its page tries again after LINK_RETRY_MS.
    try {
      await chat.bridge.links.linkTicket(ticket.channelId);
    } catch (err) {
      deps.logger.warn({ err, channelId: ticket.channelId }, 'portal tickets: could not link a new ticket');
    }
    return { id: String(ticket.id) };
  }

  /** Close with a reason (its author and its staff); a silence does not stop it. */
  async close(who: PortalPerson, id: number, reason: string): Promise<void> {
    await this.reach(who, id);
    await this.d.parts.close.close(who.actor, id, masked(reason), this.d.deps.now());
  }

  async claim(who: PortalPerson, id: number): Promise<void> {
    await this.reach(who, id);
    await this.d.parts.service.claim(who.actor, id);
  }

  async addUser(who: PortalPerson, id: number, token: string): Promise<void> {
    const { parts, deps } = this.d;
    await this.reach(who, id);
    // The permission first: who may not add learns nothing of the token, and no identity is made for them.
    await parts.service.handled(who.actor, id);
    const ref = await this.pick(token);
    const target: Person =
      'identityId' in ref
        ? { id: ref.identityId, discordUserId: null }
        : { id: await deps.identities.forDiscord(ref.discordUserId), discordUserId: ref.discordUserId };
    await parts.service.addUser(who.actor, id, target, deps.now());
  }

  private async detail(
    who: PortalPerson,
    t: TicketRow,
    role: PortalTicketRole,
    channel: PortalChannel | null,
  ): Promise<PortalTicket> {
    const [tags, author, claimedBy, form] = await Promise.all([
      this.tags([t]),
      this.nameOf(t.authorId),
      t.claimedBy === null ? null : this.nameOf(t.claimedBy),
      this.form(t.form),
    ]);
    // Only an open ticket: the services refuse every action on one being closed (tickets.closing).
    const open = t.status === 'open';
    return {
      ...summary(t, role, tags, channel?.unread ?? 0),
      author,
      claimedBy,
      form,
      // As the bell shows it (notices.ts): names of the cache, never a snowflake or a uuid.
      closeReason:
        t.status === 'closed' && t.closeReason !== null
          ? bellText(t.closeReason, cachedName(this.d.deps.gateway()))
          : null,
      channel,
      can: {
        close: open && canCloseTicket(who.actor, t),
        claim: open && canHandleTicket(who.actor, t) && t.claimedBy !== who.person.id,
        addUser: open && canHandleTicket(who.actor, t),
      },
    };
  }

  /** The form as typed; the reported person by name, never by id. */
  private async form(f: TicketForm): Promise<PortalTicketForm> {
    switch (f.type) {
      case 'support':
        return { type: 'support', topic: f.topic, description: f.description };
      case 'report': {
        const reported = f.reportedIdentityId
          ? await this.nameOf(asIdentityId(f.reportedIdentityId))
          : (this.d.deps.gateway().cachedMember(f.reportedUserId)?.displayName ?? portalStrings.formerMember);
        return { type: 'report', reported, what: f.what };
      }
      case 'diplomacy':
        return { type: 'diplomacy', allianceState: f.allianceState, topic: f.topic, message: f.message };
      case 'application':
        return { type: 'application', fid: f.fid, why: f.why };
    }
  }

  /**
   * The open tickets of the person (author, added, taken) with unread messages: the dot on More. Only the
   * ones the person still reaches: a staff member who lost the role does not count the tickets they took. A muted
   * ticket does not count, as a muted channel of the chat in `unread`.
   */
  async unreadCount(who: PortalPerson): Promise<number> {
    const me = who.person.id;
    const { bridge } = this.d.chat;
    const [view, open, added, muted] = await Promise.all([
      this.d.deps.gateway().permissionView(),
      this.d.parts.repo.notClosed(),
      this.d.parts.participants.openTicketIdsOf(me),
      bridge.repo.muted(me),
    ]);
    const addedSet = new Set(added);
    const channels = open
      .filter((t) => t.authorId === me || addedSet.has(t.id) || t.claimedBy === me)
      .filter((t) => this.role(view, who, t, addedSet) !== null)
      .map((t) => t.channelId)
      .filter((channelId) => bridge.linked.has(channelId) && !muted.has(channelId));
    const unread = await bridge.repo.unread(me, channels);
    return [...unread.values()].filter((u) => u.unread > 0).length;
  }
}
