import { and, inArray } from 'drizzle-orm';
import type { AllianceRoleRef } from '../../../core/actor.ts';
import type { Db } from '../../../core/db/client.ts';
import { portalChannelMutes } from '../../../core/db/schema.ts';
import type { GuildGateway, PermissionView } from '../../../core/gateway/types.ts';
import type { IdentityRepo } from '../../../core/identity/identityRepo.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import type { LiveBus } from '../../../core/live.ts';
import { cutText } from '../../../core/text.ts';
import { isForumPost } from '../../bridge/kinds.ts';
import type { BridgeMessageRow, PortalChannelRow } from '../../bridge/repo.ts';
import type { MemberRepo } from '../../members/memberRepo.ts';
import { expectedRoleIds } from '../../members/roles.ts';
import { serverText } from '../i18n/index.ts';
import type { ChatServices } from '../routes/services.ts';
import { maskUuids, pushBody } from './excerpt.ts';
import { placeTitle, pushPlace } from './places.ts';
import type { PushService } from './push.ts';
import { PUSH_TITLE_MAX } from './sender.ts';
import type { ChannelWatch } from './watching.ts';

/** Older than this, a message is old news (the catch-up after a restart, the link of a channel): no push. */
export const MENTION_FRESH_MS = 10 * 60_000;
export const MENTION_TTL_S = 86_400;
/** The messages already seen, the newest kept: a message published twice pushes once. */
const REMEMBERED = 1000;

export interface MentionDeps {
  live: LiveBus;
  chat: ChatServices;
  push: PushService;
  watching: ChannelWatch;
  identities: IdentityRepo;
  members: MemberRepo;
  allianceRoles: () => Promise<AllianceRoleRef[]>;
  gateway: () => GuildGateway;
  now: () => Date;
}

/** Who of `ids` muted one of these places (a post and its forum). */
export async function mutedIn(
  db: Db,
  channelIds: readonly string[],
  ids: readonly IdentityId[],
): Promise<Set<IdentityId>> {
  const rows = await db
    .select({ id: portalChannelMutes.identityId })
    .from(portalChannelMutes)
    .where(
      and(
        inArray(portalChannelMutes.channelId, [...channelIds]),
        inArray(portalChannelMutes.identityId, [...ids]),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * A message a place had before it joined the portal: the history loaded by its link, the card of a ticket.
 * Nobody got it in the portal then, and a push for it now would come late, for people with Discord a second time. A
 * message of Discord carries the time of Discord (the one of its snowflake), and linkedAt is never before the webhook of
 * the place on that same clock: the history of a channel or a ticket counts as before whatever the
 * clock of the VPS; a thread shares the older webhook of its forum, so its linkedAt is the time of the bot. A message of
 * the portal never does: it can only be written in a place already linked, and it carries the time of the bot, which is
 * behind linkedAt for a while when the clock of Discord is ahead.
 */
export function beforeLink(
  row: Pick<BridgeMessageRow, 'viaPortal' | 'createdAt'>,
  link: PortalChannelRow,
): boolean {
  return !row.viaPortal && row.createdAt <= link.linkedAt;
}

/** The person sees the place now, with the permissions of Discord or as a person of a ticket: never text of a hidden one. */
export async function seesNow(
  d: Pick<MentionDeps, 'identities' | 'chat' | 'members'>,
  id: IdentityId,
  view: PermissionView,
  refs: readonly AllianceRoleRef[],
  channelId: string,
): Promise<boolean> {
  const { access } = d.chat.bridge;
  const person = await d.identities.person(id);
  if (!person) return false;
  if (person.discordUserId !== null) {
    const info = d.chat.names.member(person.discordUserId);
    return (
      info !== null &&
      access.canView(
        view,
        { roleIds: info.roleIds, discordUserId: info.id, administrator: info.administrator },
        channelId,
      )
    );
  }
  const member = await d.members.get(id);
  return (
    member?.status === 'approved' &&
    access.canView(
      view,
      {
        roleIds: [...expectedRoleIds(member, refs)],
        discordUserId: null,
        administrator: false,
        identityId: id,
      },
      channelId,
    )
  );
}

/**
 * The pushes of the messages: `mention` for a mention or an answer to a message of one's own, in the
 * chat, a ticket or the thread of a suggestion; `ticket` for every message of a ticket to its people.
 */
export class MentionPushes {
  private readonly d: MentionDeps;
  private readonly seen = new Set<number>();

  constructor(d: MentionDeps) {
    this.d = d;
  }

  /** A message everyone of the channel sees now (`sent`) may push; the rest never does. */
  start(): () => void {
    return this.d.live.subscribe((event) => {
      if (event.kind !== 'chat' || event.type !== 'message' || event.onlyFor !== null) return;
      if (!this.d.push.enabled) return;
      this.d.push.later(() => this.handle(event.messageId));
    });
  }

  async handle(messageId: number): Promise<void> {
    // Remembered before anything is read: the same id published twice in a row pushes once.
    if (this.seen.has(messageId)) return;
    this.remember(messageId);
    const { bridge, names } = this.d.chat;
    const row = await bridge.repo.message(messageId);
    const now = this.d.now();
    if (!row || row.status !== 'sent' || now.getTime() - row.createdAt.getTime() > MENTION_FRESH_MS) return;
    // Most messages mention nobody: they stop here, before any other read. A message of a ticket goes
    // on: its people get it anyway.
    if (row.mentionedIdentityIds.length === 0 && bridge.linked.place(row.channelId)?.kind !== 'ticket')
      return;
    const link = await bridge.repo.channel(row.channelId);
    if (!link) return;
    if (beforeLink(row, link)) return;
    const view = await this.d.gateway().permissionView();
    const place = await pushPlace(bridge.deps.db, link, view);
    if (place === null) return;
    // The people of a ticket get `ticket` for every message of a person, never a `mention`; the others only for a
    // mention or a reply. One push per person and message: who is in the ticket and also mentioned gets the `ticket` one,
    // or nothing with push.ticket off.
    const members = place.kind === 'ticket' ? place.members : [];
    // What the bot writes in a ticket tells what happened (a claim, an Add user, the reminder of the staff): no `ticket`
    // for it. "New message" would say nothing, and the push of an Add user would take the one of its notice off the
    // screen (the same page, the same tag). A mention of the bot still reaches who is not in the ticket.
    const ticketed = row.authorDiscordId !== null && row.authorDiscordId === view.bot.id ? [] : members;
    const candidates = [
      ...new Set([...ticketed, ...row.mentionedIdentityIds.filter((id) => !members.includes(id))]),
    ].filter((id) => id !== row.authorIdentityId);
    if (candidates.length === 0) return;
    // The silence of a forum covers its posts.
    const [refs, muted] = await Promise.all([
      this.d.allianceRoles(),
      mutedIn(
        bridge.deps.db,
        isForumPost(link) ? [row.channelId, link.parentId] : [row.channelId],
        candidates,
      ),
    ]);
    // Who sees the place now, with the permissions of Discord or as a person of the ticket.
    const people = new Set<IdentityId>();
    for (const id of candidates) {
      if (muted.has(id) || this.d.watching.watching(id, row.channelId, now.getTime())) continue;
      if (await seesNow(this.d, id, view, refs, row.channelId)) people.add(id);
    }
    if (people.size === 0) return;
    if (place.kind === 'ticket' && ticketed.length > 0) {
      // No word of the ticket on a lock screen: its number only.
      await this.d.push.toPeople(
        ticketed.filter((id) => people.has(id)),
        'ticket',
        (lang) => ({
          type: 'ticket',
          title: serverText(lang, 'push.ticket.message', { ticket: place.ticket }),
          body: serverText(lang, 'push.ticket.body'),
          url: place.url,
        }),
        { ttlSeconds: MENTION_TTL_S, urgency: 'high' },
      );
    }
    const mentioned = [...people].filter((id) => !members.includes(id));
    if (mentioned.length === 0) return;
    const replied = row.replyToId === null ? null : await bridge.repo.message(row.replyToId);
    const repliedTo = replied?.authorIdentityId ?? null;
    // The names of the text from the cache; no channel is named (the reader may not see it).
    const { authors, names: found } = await names.of([row], view);
    const author = authors.get(row.id)?.name ?? null;
    const send = (ids: IdentityId[], reply: boolean) =>
      this.d.push.toPeople(
        ids,
        'mention',
        (lang) => ({
          type: 'mention',
          // The name of the author (a webhook may be called anything) and of the place: no uuid either.
          title: cutText(
            maskUuids(placeTitle(lang, place, reply, author ?? serverText(lang, 'push.someone'))),
            PUSH_TITLE_MAX,
          ),
          body: pushBody(link.kind, row, found, lang),
          url: place.url,
        }),
        { ttlSeconds: MENTION_TTL_S, urgency: 'high' },
      );
    await send(
      mentioned.filter((id) => id === repliedTo),
      true,
    );
    await send(
      mentioned.filter((id) => id !== repliedTo),
      false,
    );
  }

  private remember(id: number): void {
    this.seen.add(id);
    if (this.seen.size <= REMEMBERED) return;
    const oldest = this.seen.values().next().value;
    if (oldest !== undefined) this.seen.delete(oldest);
  }
}
