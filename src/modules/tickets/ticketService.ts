import { z } from 'zod';
import { MODERATOR_ROLE_KEY } from '../../core/actor.ts';
import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { MemberInfo } from '../../core/gateway/types.ts';
import {
  asIdentityId,
  isIdentityId,
  mention,
  type IdentityId,
  type Person,
} from '../../core/identity/types.ts';
import type { Actor } from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import { bestEffort } from '../members/bestEffort.ts';
import { personById, personOfActor } from '../members/deps.ts';
import { membersStrings } from '../members/strings.ts';
import type { MemberRow } from '../members/types.ts';
import type { Alliance } from '../structure/allianceRepo.ts';
import { HOUR_MS, unix } from '../structure/duration.ts';
import { structureStrings } from '../structure/strings.ts';
import {
  AUTHOR_ALLOW,
  canCloseTicket,
  canHandleTicket,
  isModeratorTicket,
  staffRoles,
  ticketOverwrites,
  type TicketScope,
} from './access.ts';
import type { TicketsDeps } from './deps.ts';
import { applicationInput, simpleForm } from './forms.ts';
import { cardUpdate, inactivityReminder, notice, openingCard, ticketName, type CardView } from './render.ts';
import { ticketsStrings as s } from './strings.ts';
import type { CreateResult } from './ticketRepo.ts';
import type { OpenInput, ReportForm, TicketForm, TicketRow, TicketType } from './types.ts';

export const INACTIVITY_JOB = 'tickets.inactivity';
export const INACTIVITY_MS = 72 * HOUR_MS;
export const INACTIVITY_ATTEMPTS = 10;
/** Discord allows 50 channels in a category. */
export const CATEGORY_LIMIT = 50;
const MINUTE_MS = 60_000;

const inactivityPayload = z.object({ ticketId: z.number().int(), dueAt: z.string() });

/** Opening a ticket, the lookups of the buttons and commands, Claim, Add user and the inactivity reminder. */
export class TicketService {
  private readonly deps: TicketsDeps;

  constructor(deps: TicketsDeps) {
    this.deps = deps;
  }

  /** Before the form: may this person open a ticket of this type? The alliances for the application menu. */
  async prepareOpen(actor: Actor, type: TicketType): Promise<Alliance[]> {
    await this.checkCanOpen(actor, type);
    // Reads only, so the form opens in time: a ticket left without its channel is closed by open().
    await this.orphanOf(actor.identityId, type);
    if (type !== 'application') return [];
    await this.checkNotMember(actor.identityId);
    const alliances = await this.deps.alliances.listActive();
    if (alliances.length === 0) throw new UserFacingError(membersStrings.noAlliancesOpen);
    return alliances.slice(0, 25);
  }

  /** The channel in 🎫 TICKETS, the card with the form data and the mentions, the inactivity check. */
  async open(
    actor: Actor,
    input: OpenInput,
    now = new Date(),
    opts: { minIntervalMs?: number } = {},
  ): Promise<TicketRow> {
    const author = await this.checkCanOpen(actor, input.type);
    await this.checkNoneOpen(actor.identityId, input.type, now);
    const { allianceId, form } = await this.buildForm(actor.identityId, author, input);
    const gw = this.deps.gateway();
    const categoryId = await this.deps.setup.categoryId('tickets', null);
    if (!categoryId) throw new UserFacingError(structureStrings.runSetupFirst);
    if ((await gw.countChildren(categoryId)) >= CATEGORY_LIMIT)
      throw new UserFacingError(s.ticketsFull, { key: ERROR_KEYS.ticketsFull });
    const scope: TicketScope = { type: input.type, allianceId, form };
    const staffRoleIds = await this.staffRoleIds(scope);
    const overwrites = ticketOverwrites({
      ...(await gw.identity()),
      authorDiscordId: actor.discordUserId,
      staffRoleIds,
    });
    const alliance = allianceId === null ? null : await this.deps.alliances.findById(allianceId);
    const created: { channelId?: string } = {};
    let result: CreateResult;
    try {
      result = await this.deps.repo.create(
        {
          type: input.type,
          authorId: actor.identityId,
          allianceId,
          form,
          now,
          participants: actor.discordUserId === null ? [actor.identityId] : [],
          ...(opts.minIntervalMs !== undefined && { minIntervalMs: opts.minIntervalMs }),
        },
        async (id) => {
          const channelId = await gw.createChannel({
            name: ticketName({ id, type: input.type }),
            type: 'text',
            parentId: categoryId,
            overwrites,
          });
          created.channelId = channelId;
          const view: CardView = {
            ticket: { id, type: input.type, createdAt: now, form },
            alliance,
            author: await this.deps.identities.discordText(personOfActor(actor)),
            claimedBy: null,
            reported: await this.reportedText(form),
          };
          const cardMessageId = await gw.sendMessage(
            channelId,
            // Only an author with Discord is pinged.
            openingCard(
              view,
              this.mentionIds(scope, staffRoleIds),
              actor.discordUserId ? [actor.discordUserId] : [],
            ),
          );
          return { channelId, cardMessageId };
        },
      );
    } catch (err) {
      // The ticket row is gone with the transaction: the channel must go too.
      const { channelId } = created;
      if (channelId)
        await bestEffort(this.deps.logger, 'ticket channel cleanup', () => gw.deleteChannel(channelId));
      throw err;
    }
    if (result.kind === 'tooSoon') {
      throw new UserFacingError(s.tooSoon(unix(result.retryAt)), {
        key: ERROR_KEYS.ticketTooSoon,
        params: { time: result.retryAt.toISOString() },
      });
    }
    if (result.kind === 'duplicate') {
      // A second submit of the same form lost the race: it points to the ticket of the first.
      await this.checkNoneOpen(actor.identityId, input.type, now);
      throw new UserFacingError(s.alreadyOpenNoLink, { key: ERROR_KEYS.ticketAlreadyOpen });
    }
    const { ticket } = result;
    await this.scheduleInactivity(ticket.id, now);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'ticket.open',
      target: ticketName(ticket),
      ...(alliance ? { details: { alliance: alliance.tag } } : {}),
      allianceId: ticket.allianceId,
    });
    // The portal links the channel and tells the staff; it never fails the opening.
    await this.deps.notices.send(
      { kind: 'ticket.opened', ticketId: ticket.id, channelId: ticket.channelId, authorId: ticket.authorId },
      this.deps.logger,
    );
    return ticket;
  }

  /** The ticket of the channel where a /ticket command was used. */
  async inChannel(channelId: string | null): Promise<TicketRow> {
    const ticket = channelId === null ? null : await this.deps.repo.byChannel(channelId);
    if (!ticket || ticket.status === 'closed') throw new UserFacingError(s.notATicket);
    return ticket;
  }

  /** An open ticket whose staff includes the actor: Claim, Add user, Accept & register. */
  async handled(actor: Actor, ticketId: number): Promise<TicketRow> {
    const ticket = await this.openTicket(ticketId);
    if (!canHandleTicket(actor, ticket)) throw new UserFacingError(coreStrings.noPermission);
    return ticket;
  }

  /** An open ticket the actor may close: its staff and its author. */
  async closable(actor: Actor, ticketId: number): Promise<TicketRow> {
    const ticket = await this.openTicket(ticketId);
    if (!canCloseTicket(actor, ticket)) throw new UserFacingError(coreStrings.noPermission);
    return ticket;
  }

  /** The ids of the staff roles that see a ticket of this scope, for overwrites and mentions. */
  async staffRoleIds(scope: TicketScope): Promise<string[]> {
    const active = (await this.deps.alliances.listActive()).map((a) => a.id);
    const ids: string[] = [];
    for (const ref of staffRoles(scope, active)) {
      const id = await this.deps.setup.roleId(ref.key, ref.allianceId);
      if (id) ids.push(id);
    }
    return ids;
  }

  /**
   * The roles to ping: the staff roles, plus the Admin role on the tickets the Admins handle with the
   * Moderators (reports, Guest support) and when no staff role exists (a report on a Moderator: only Admin).
   */
  mentionIds(scope: TicketScope, staffRoleIds: readonly string[]): string[] {
    if (staffRoleIds.length > 0 && !isModeratorTicket(scope)) return [...staffRoleIds];
    return [...staffRoleIds, this.deps.adminRoleId];
  }

  /** What the card shows: the ticket and its alliance. */
  async cardView(ticket: TicketRow): Promise<CardView> {
    const alliance =
      ticket.allianceId === null ? null : await this.deps.alliances.findById(ticket.allianceId);
    const author = await this.deps.identities.discordText(await personById(this.deps, ticket.authorId));
    const claimedBy =
      ticket.claimedBy === null
        ? null
        : await this.deps.identities.discordText(await personById(this.deps, ticket.claimedBy));
    return { ticket, alliance, author, claimedBy, reported: await this.reportedText(ticket.form) };
  }

  /** The reported person without Discord as Discord shows them, `{nickname} (portal)`; null for any other ticket. */
  private async reportedText(form: TicketForm): Promise<string | null> {
    if (form.type !== 'report' || !form.reportedIdentityId) return null;
    const id = asIdentityId(form.reportedIdentityId);
    return this.deps.identities.discordText(await personById(this.deps, id));
  }

  /** A plain name for the portal (a notification, the page of a ticket): the server name, the main nickname, or "Someone". */
  async displayName(id: IdentityId): Promise<string> {
    const person = await this.deps.identities.person(id);
    const info = person?.discordUserId ? await this.deps.gateway().getMember(person.discordUserId) : null;
    return info?.displayName ?? (await this.deps.members.mainAccount(id))?.nickname ?? s.someone;
  }

  async claim(actor: Actor, ticketId: number): Promise<TicketRow> {
    const ticket = await this.handled(actor, ticketId);
    if (ticket.claimedBy === actor.identityId)
      throw new UserFacingError(s.alreadyClaimed, { key: ERROR_KEYS.ticketAlreadyClaimed });
    const claimed = await this.deps.repo.claim(ticket.id, actor.identityId);
    if (!claimed) throw new UserFacingError(s.ticketClosed, { key: ERROR_KEYS.ticketClosed });
    const gw = this.deps.gateway();
    const view = await this.cardView(claimed);
    await bestEffort(this.deps.logger, 'ticket card update', () =>
      gw.editMessage(claimed.channelId, claimed.cardMessageId, cardUpdate(view)),
    );
    await gw.sendMessage(
      claimed.channelId,
      notice(s.claimNotice(await this.deps.identities.discordText(personOfActor(actor)))),
    );
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'ticket.claim',
      target: ticketName(claimed),
      allianceId: claimed.allianceId,
    });
    return claimed;
  }

  /**
   * Lets one more person see and write in the ticket: a person of the server with the
   * permission on the channel, an approved member without Discord with a row of ticket_participants. Both are recorded
   * there (the list and the pushes of the portal). The reported user of a report is never added by itself.
   */
  async addUser(actor: Actor, ticketId: number, target: Person, now = new Date()): Promise<void> {
    const ticket = await this.handled(actor, ticketId);
    if (target.id === ticket.authorId) {
      throw new UserFacingError(s.alreadyInTicket, { key: ERROR_KEYS.ticketAlreadyIn });
    }
    const gw = this.deps.gateway();
    const by = await this.deps.identities.discordText(personOfActor(actor));
    const announce = async () =>
      gw.sendMessage(
        ticket.channelId,
        notice(
          s.userAdded(await this.deps.identities.discordText(target), by),
          target.discordUserId === null ? [] : [target.discordUserId],
        ),
      );
    if (target.discordUserId === null) {
      const member = await this.deps.members.get(target.id);
      if (member?.status !== 'approved')
        throw new UserFacingError(s.notAMember, { key: ERROR_KEYS.ticketNotMember });
      if (!(await this.deps.participants.add(ticket.id, target.id, actor.identityId, now))) {
        throw new UserFacingError(s.alreadyAdded, { key: ERROR_KEYS.ticketAlreadyIn });
      }
      // The row gives the access: the message only informs, so the audit and the notice follow the row.
      await bestEffort(this.deps.logger, 'ticket add user message', announce);
    } else {
      const info = await gw.getMember(target.discordUserId);
      if (!info)
        throw new UserFacingError(membersStrings.userNotInServer, { key: ERROR_KEYS.ticketNotMember });
      if (info.bot) throw new UserFacingError(s.cannotAddBot);
      // allowMember also restores an overwrite that was lost; a person already in gets no second message.
      await gw.allowMember(ticket.channelId, target.discordUserId, AUTHOR_ALLOW);
      if (!(await this.deps.participants.add(ticket.id, target.id, actor.identityId, now))) {
        throw new UserFacingError(s.alreadyAdded, { key: ERROR_KEYS.ticketAlreadyIn });
      }
      await announce();
    }
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'ticket.add_user',
      target: ticketName(ticket),
      details: { user: mention(target) },
      allianceId: ticket.allianceId,
    });
    await this.deps.notices.send(
      {
        kind: 'ticket.added',
        ticketId: ticket.id,
        channelId: ticket.channelId,
        identityId: target.id,
        hasDiscord: target.discordUserId !== null,
        by: await this.displayName(actor.identityId),
      },
      this.deps.logger,
    );
  }

  /**
   * A person of the portal linked Discord: with Discord their row of ticket_participants
   * no longer opens the channel, so the channels of their open tickets (author or added) get the permission of an author
   * on Discord. Each channel on its own: one that fails is logged. Returns the channels where it worked.
   */
  async grantDiscord(identityId: IdentityId, discordUserId: string): Promise<string[]> {
    const added = new Set(await this.deps.participants.openTicketIdsOf(identityId));
    const mine = (await this.deps.repo.notClosed()).filter(
      (t) => t.authorId === identityId || added.has(t.id),
    );
    const gw = this.deps.gateway();
    const granted: string[] = [];
    for (const t of mine) {
      const ok = await bestEffort(this.deps.logger, 'ticket permission after a Discord link', () =>
        gw.allowMember(t.channelId, discordUserId, AUTHOR_ALLOW),
      );
      if (ok) granted.push(t.channelId);
    }
    return granted;
  }

  /**
   * Job `tickets.inactivity`: 72 hours after the last message the staff is reminded in the channel, then
   * again every 72 hours without messages. The ticket never closes by itself.
   */
  async handleInactivity(payload: unknown, now: Date): Promise<void> {
    const { ticketId, dueAt } = inactivityPayload.parse(payload);
    const ticket = await this.deps.repo.get(ticketId);
    if (!ticket || ticket.status === 'closed') return;
    // Only the check whose dueAt matches the saved last activity acts; any other does nothing.
    if (ticket.lastActivityAt.getTime() + INACTIVITY_MS !== Date.parse(dueAt)) return;
    if (ticket.status === 'closing') {
      // A Close is running: look again in a minute.
      await this.deps.scheduler.enqueue(INACTIVITY_JOB, new Date(now.getTime() + MINUTE_MS), payload, {
        maxAttempts: INACTIVITY_ATTEMPTS,
      });
      return;
    }
    const gw = this.deps.gateway();
    if (!(await gw.getChannel(ticket.channelId))) {
      await this.closeOrphan(ticket, now);
      return;
    }
    const last = await gw.lastMessageAt(ticket.channelId);
    const activity = last && last > ticket.lastActivityAt ? last : ticket.lastActivityAt;
    if (now.getTime() - activity.getTime() < INACTIVITY_MS) {
      await this.scheduleInactivity(ticket.id, activity);
      return;
    }
    const roleIds = this.mentionIds(ticket, await this.staffRoleIds(ticket));
    const claimed = ticket.claimedBy === null ? null : await personById(this.deps, ticket.claimedBy);
    await gw.sendMessage(
      ticket.channelId,
      inactivityReminder(
        claimed && {
          who: await this.deps.identities.discordText(claimed),
          // A person without Discord is named, not pinged.
          users: claimed.discordUserId === null ? [] : [claimed.discordUserId],
        },
        roleIds,
      ),
    );
    await this.scheduleInactivity(ticket.id, now);
  }

  /**
   * At startup: every non-closed ticket with no pending inactivity job gets one, due 72 hours after its
   * last_activity_at (or now, if that is past), with that dueAt in its payload; last_activity_at is not changed.
   * Returns how many jobs it queued.
   */
  async recoverInactivity(now: Date): Promise<number> {
    const missing = await this.deps.repo.withoutPendingCheck(INACTIVITY_JOB);
    for (const ticket of missing) {
      const dueAt = new Date(ticket.lastActivityAt.getTime() + INACTIVITY_MS);
      const runAt = dueAt > now ? dueAt : now;
      await this.deps.scheduler.enqueue(
        INACTIVITY_JOB,
        runAt,
        { ticketId: ticket.id, dueAt: dueAt.toISOString() },
        { maxAttempts: INACTIVITY_ATTEMPTS },
      );
    }
    return missing.length;
  }

  /** The next check: a job due 72 hours after `activity` (up to INACTIVITY_ATTEMPTS attempts), with that dueAt in its payload; then last_activity_at = `activity`. */
  private async scheduleInactivity(ticketId: number, activity: Date): Promise<void> {
    const dueAt = new Date(activity.getTime() + INACTIVITY_MS);
    await this.deps.scheduler.enqueue(
      INACTIVITY_JOB,
      dueAt,
      { ticketId, dueAt: dueAt.toISOString() },
      { maxAttempts: INACTIVITY_ATTEMPTS },
    );
    await this.deps.repo.touch(ticketId, activity);
  }

  /**
   * Who sees #open-a-ticket may open a ticket: approved members, Guests, Diplomats, Moderators
   * and Admins.
   */
  private async checkCanOpen(actor: Actor, type: TicketType): Promise<MemberInfo | null> {
    // From the portal a person without Discord opens as the approved member they are: no MemberInfo.
    // Only support and report open without Discord: the other types need the roles and the name
    // of the server.
    if (actor.discordUserId === null) {
      if (actor.level < 1) throw new UserFacingError(coreStrings.noPermission);
      if (type !== 'support' && type !== 'report') throw new UserFacingError(coreStrings.guildOnly);
      return null;
    }
    const info = await this.deps.gateway().getMember(actor.discordUserId);
    if (!info) throw new UserFacingError(coreStrings.guildOnly);
    if (actor.isAdmin || actor.isModerator || actor.level >= 1) return info;
    for (const key of ['guest', 'diplomat']) {
      const roleId = await this.deps.setup.roleId(key, null);
      if (roleId && info.roleIds.includes(roleId)) return info;
    }
    throw new UserFacingError(s.needsVisitor);
  }

  /**
   * One ticket per type per user: refuses when the user's ticket of this type still has its channel.
   * A ticket whose channel was deleted by hand does not count: it is given back, for the caller to close.
   */
  private async orphanOf(authorId: IdentityId, type: TicketType): Promise<TicketRow | null> {
    const existing = await this.deps.repo.openOf(authorId, type);
    if (!existing) return null;
    if (await this.deps.gateway().getChannel(existing.channelId)) {
      throw new UserFacingError(s.alreadyOpen(existing.channelId), { key: ERROR_KEYS.ticketAlreadyOpen });
    }
    return existing;
  }

  /** The check of orphanOf, then the ticket left without its channel is closed, so it no longer counts. */
  private async checkNoneOpen(authorId: IdentityId, type: TicketType, now: Date): Promise<void> {
    const orphan = await this.orphanOf(authorId, type);
    if (orphan) await this.closeOrphan(orphan, now);
  }

  /** An approved member does not apply: they change alliance through the staff. */
  private async checkNotMember(identityId: IdentityId): Promise<MemberRow | null> {
    const member = await this.deps.members.get(identityId);
    if (member?.status !== 'approved') return member;
    const alliance = await this.deps.alliances.findById(member.allianceId);
    throw new UserFacingError(s.alreadyMemberApply(alliance?.tag ?? '?'));
  }

  private async buildForm(
    identityId: IdentityId,
    author: MemberInfo | null,
    input: OpenInput,
  ): Promise<{ allianceId: number | null; form: TicketForm }> {
    if (input.type !== 'application') {
      const form = simpleForm(input);
      if (form.type === 'report') return { allianceId: null, form: await this.reportForm(form) };
      if (input.type !== 'support') return { allianceId: null, form };
      // Support goes to the staff of the author's alliance; a Guest's to the Admins.
      const member = await this.deps.members.get(identityId);
      return { allianceId: member?.status === 'approved' ? member.allianceId : null, form };
    }
    // An application needs the Discord name and roles of the author.
    if (author === null) throw new UserFacingError(coreStrings.guildOnly);
    const app = applicationInput(input);
    const alliance = Number.isInteger(app.allianceId)
      ? await this.deps.alliances.findById(app.allianceId)
      : null;
    if (alliance?.status !== 'active') throw new UserFacingError(membersStrings.allianceUnavailable);
    const member = await this.checkNotMember(identityId);
    // The same lookup and timeout as the registration; any failure only becomes a warning on the card.
    const result = await this.deps.provider.lookup(app.fid);
    if (result.status === 'unavailable') {
      this.deps.logger.warn({ reason: result.reason }, 'player lookup unavailable');
    }
    return {
      allianceId: alliance.id,
      form: {
        type: 'application',
        fid: app.fid,
        furnaceLevel: app.furnaceLevel,
        why: app.why,
        discordName: author.displayName,
        lookup: result.status,
        player: result.status === 'found' ? result.player : null,
        previouslyApproved: member ? member.previouslyApproved || member.approvedAt !== null : false,
      },
    };
  }

  /**
   * A report on a user who holds the Moderator role now is marked in its form, so the Admins only handle it
   * (access.ts). A user not in the server, or no Moderator role, leaves the form as it is.
   * A person given by identity is read first, before any channel exists: one with Discord is reported as their
   * snowflake, so the same check and card apply; one without Discord is never a Moderator.
   */
  private async reportForm(input: ReportForm): Promise<ReportForm> {
    let form = input;
    if (input.reportedIdentityId) {
      const id = input.reportedIdentityId;
      const person = isIdentityId(id) ? await this.deps.identities.person(id) : null;
      if (!person) throw new UserFacingError(s.personGone, { key: ERROR_KEYS.personGone });
      if (person.discordUserId === null) return { ...input, reportedIdentityId: person.id };
      form = { type: 'report', reportedUserId: person.discordUserId, what: input.what };
    }
    const roleId = await this.deps.setup.roleId(MODERATOR_ROLE_KEY, null);
    if (!roleId) return form;
    const reported = await this.deps.gateway().getMember(form.reportedUserId);
    return reported?.roleIds.includes(roleId) ? { ...form, reportedModerator: true } : form;
  }

  private async openTicket(id: number): Promise<TicketRow> {
    const ticket = await this.deps.repo.get(id);
    if (!ticket) throw new UserFacingError(s.ticketNotFound, { key: ERROR_KEYS.ticketNotFound });
    if (ticket.status === 'closing')
      throw new UserFacingError(s.closeInProgress, { key: ERROR_KEYS.ticketClosing });
    if (ticket.status === 'closed')
      throw new UserFacingError(s.ticketClosed, { key: ERROR_KEYS.ticketClosed });
    return ticket;
  }

  /** A ticket whose channel was deleted by hand: closed without a transcript, so it no longer counts. */
  private async closeOrphan(ticket: TicketRow, now: Date): Promise<void> {
    const closed = await this.deps.repo.finishClose(ticket.id, {
      // The bot closes it: no closer.
      closedBy: null,
      reason: s.orphanReason,
      closedAt: now,
      transcriptMessageId: null,
    });
    if (!closed) return;
    await bestEffort(this.deps.logger, 'ticket participants', () => this.deps.participants.clear(ticket.id));
    await this.deps.audit.record({
      actorId: null,
      action: 'ticket.close',
      target: ticketName(ticket),
      details: { reason: s.orphanReason },
      allianceId: ticket.allianceId,
    });
  }
}
