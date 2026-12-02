import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { eventRsvps, members, portalPrefs, pushSubscriptions } from '../../../core/db/schema.ts';
import type { GuildGateway } from '../../../core/gateway/types.ts';
import type { IdentityRepo } from '../../../core/identity/identityRepo.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import type { Logger } from '../../../core/logger.ts';
import type { Notice } from '../../../core/notices.ts';
import { isStaffOf } from '../../../core/permissions.ts';
import { cutText } from '../../../core/text.ts';
import { viewerOf } from '../../bridge/access.ts';
import { chatEvent } from '../../bridge/live.ts';
import { optionState } from '../../events/attendanceRules.ts';
import { ticketNumber } from '../../tickets/render.ts';
import type { PortalAuth } from '../auth/portalAuth.ts';
import type { PortalTicketsParts } from '../deps.ts';
import { serverText, soonText } from '../i18n/index.ts';
import type { PortalNotifications } from '../notify/notifications.ts';
import { offersStaffPush } from '../prefs.ts';
import type { ChatServices } from '../routes/services.ts';
import { bellText, cachedName, pushExcerpt } from './excerpt.ts';
import type { PushService } from './push.ts';
import { PUSH_BODY_MAX, PUSH_TITLE_MAX } from './sender.ts';

/** A reminder is useless after the start: the push services keep it at most until then. */
export const EVENT_TTL_MIN_S = 60;

/** The pushes of a request stay seven days at the push services. */
export const REQUEST_TTL_S = 7 * 86_400;

/** The pushes of a ticket that is not a message stay seven days at the push services, like a request. */
export const TICKET_TTL_S = 7 * 86_400;

/** A reason written on Discord or in the panel has no names of the cache to show: a mention becomes its @id. */
const NO_NAMES = { users: {}, roles: {}, channels: {} };

export interface NoticeHandlerDeps {
  db: Db;
  push: PushService;
  notifications: PortalNotifications;
  /** Who is staff of an alliance now, for the staff pushes. */
  auth: PortalAuth;
  /** Who has Discord now: the close of a ticket reads its author again. */
  identities: IdentityRepo;
  /** The places of the tickets in the portal; null without the bridge module. */
  chat: ChatServices | null;
  /** The permissions of the server, for the staff push of a new ticket. */
  gateway: () => GuildGateway;
  /** The services of the tickets; null without the tickets module. */
  tickets: PortalTicketsParts | null;
  logger: Logger;
}

/** What the portal does with the notices of the modules. */
export class PortalNoticeHandler {
  private readonly d: NoticeHandlerDeps;

  constructor(d: NoticeHandlerDeps) {
    this.d = d;
  }

  async handle(n: Notice): Promise<void> {
    switch (n.kind) {
      case 'event.reminder':
        // A reminder is only a push: without pushes (no VAPID keys) nothing is read.
        if (this.d.push.enabled) this.d.push.later(() => this.eventPush(n));
        return;
      case 'event.posted':
        await this.announcementPosted(n.messageId);
        return;
      case 'request.approved':
        await this.d.notifications.add(n.identityId, 'approved', { alliance: n.allianceTag, rank: n.rank });
        if (this.d.push.enabled) {
          this.d.push.later(() =>
            this.d.push.toPeople(
              [n.identityId],
              'request',
              (lang) => ({
                type: 'request',
                title: serverText(lang, 'push.approved.title', { alliance: n.allianceTag }),
                body: serverText(lang, 'push.approved.body'),
                url: '/portal/',
              }),
              { ttlSeconds: REQUEST_TTL_S, urgency: 'normal' },
            ),
          );
        }
        return;
      case 'request.rejected':
        await this.d.notifications.add(n.identityId, 'rejected', {
          alliance: n.allianceTag,
          // As the bell shows every reason: names from the cache, never a snowflake or a uuid.
          reason: bellText(n.reason, cachedName(this.d.gateway())),
        });
        if (this.d.push.enabled) {
          this.d.push.later(() =>
            this.d.push.toPeople(
              [n.identityId],
              'request',
              (lang) => ({
                type: 'request',
                title: serverText(lang, 'push.rejected.title', { alliance: n.allianceTag }),
                // The reason as plain text for a lock screen: no markup of Discord, no uuid.
                body: cutText(
                  serverText(lang, 'push.rejected.body', { reason: pushExcerpt(n.reason, NO_NAMES) }),
                  PUSH_BODY_MAX,
                ),
                url: '/portal/',
              }),
              { ttlSeconds: REQUEST_TTL_S, urgency: 'normal' },
            ),
          );
        }
        return;
      case 'request.new':
        if (this.d.push.enabled) this.d.push.later(() => this.staffPush(n));
        return;
      case 'portal.silenced':
        await this.d.notifications.add(n.identityId, 'silenced', {
          time: n.until.toISOString(),
          reason: bellText(n.reason, cachedName(this.d.gateway())),
        });
        return;
      case 'portal.unsilenced':
        await this.d.notifications.add(n.identityId, 'unsilenced', {});
        return;
      case 'portal.discordLinked':
        await this.d.notifications.add(n.identityId, 'discord_linked', {
          name: n.discordName,
          username: n.discordUsername,
        });
        return;
      case 'ticket.opened':
        // The channel in the portal and the push of the staff, in the background: the opening goes on.
        if (this.d.chat !== null) {
          const { links } = this.d.chat.bridge;
          // A link that fails is a link that failed, not a push: its own line in the log.
          this.d.push.later(() =>
            links
              .linkTicket(n.channelId)
              .catch((err: unknown) =>
                this.d.logger.warn(
                  { err, channelId: n.channelId },
                  'portal tickets: could not link a ticket',
                ),
              ),
          );
          if (this.d.push.enabled) this.d.push.later(() => this.ticketStaffPush(n));
        }
        return;
      case 'ticket.added':
        // In memory before Add user answers: the next request of the person already reaches the ticket.
        if (this.d.chat !== null) await this.d.chat.bridge.linked.syncParticipants(n.channelId);
        // The bell in place of the permission on the channel, for who has no Discord.
        if (!n.hasDiscord) {
          const ticket = ticketNumber(n.ticketId);
          const written = await this.d.notifications.add(n.identityId, 'ticket_added', {
            ticket,
            by: n.by,
            id: String(n.ticketId),
          });
          // Nothing for who deleted their data: no bell, no push.
          if (written === null) return;
          this.ticketPush(
            n.identityId,
            'push.ticket.added',
            'push.ticket.body',
            ticket,
            `/portal/tickets/${n.ticketId}`,
          );
        }
        return;
      case 'ticket.closed':
        await this.ticketClosed(n);
        return;
      case 'portal.discordAttached':
        // Their tickets get the permission of an author on Discord; the memory forgets them as people without Discord.
        if (this.d.tickets !== null) {
          const channels = await this.d.tickets.service.grantDiscord(n.identityId, n.discordUserId);
          if (this.d.chat !== null) {
            for (const channelId of channels) await this.d.chat.bridge.linked.syncParticipants(channelId);
          }
        }
        return;
      case 'suggestion.status':
        // The bell only; the stream carries it like any notification.
        await this.d.notifications.add(n.identityId, 'suggestion_status', {
          id: String(n.suggestionId),
          title: n.title,
          status: n.status,
          reason: n.reason === null ? '' : bellText(n.reason, cachedName(this.d.gateway())),
        });
        return;
    }
  }

  /**
   * The bridge may save an announcement before the events service marks it posted: its card went out without the answers.
   * The row read again now carries the occurrence; a row not saved yet gets it when the bridge saves it.
   */
  private async announcementPosted(discordMessageId: string): Promise<void> {
    const chat = this.d.chat;
    if (chat === null) return;
    const row = await chat.bridge.repo.byDiscordId(discordMessageId);
    if (row !== null) chat.bridge.deps.live.publish(chatEvent('edit', row));
  }

  /**
   * A closed ticket leaves the portal with its messages also when Discord kept its channel: who was in
   * it must not read it any more. A place still being linked has no row yet: linkTicket takes it away when it finds the
   * ticket closed. Then the bell of the author without Discord, in place of the DM.
   */
  private async ticketClosed(n: Extract<Notice, { kind: 'ticket.closed' }>): Promise<void> {
    const chat = this.d.chat;
    if (chat !== null) {
      try {
        await chat.bridge.links.dropDeleted(n.channelId);
      } catch (err) {
        // The row stays (a later start drops it if Discord deleted the channel); the memory forgets the place below,
        // so nobody reaches it as a participant, and the author is still told.
        this.d.logger.warn(
          { err, channelId: n.channelId },
          'portal tickets: could not take a closed ticket out of the portal',
        );
      }
      chat.bridge.linked.delete(n.channelId);
    }
    if (n.authorHasDiscord) return;
    // CloseService reads the author best effort, and a failed read says "no Discord": read again here.
    const author = await this.d.identities.person(n.authorId);
    if (author === null || author.discordUserId !== null) return;
    const ticket = ticketNumber(n.ticketId);
    const written = await this.d.notifications.add(n.authorId, 'ticket_closed', {
      ticket,
      by: n.by,
      // As the page of the closed ticket shows it (PortalTickets.detail).
      reason: bellText(n.reason, cachedName(this.d.gateway())),
      id: String(n.ticketId),
    });
    // Nothing for who deleted their data: no bell, no push.
    if (written === null) return;
    // The reason only in the bell: it may say who was reported.
    this.ticketPush(
      n.authorId,
      'push.ticket.closed',
      'push.ticket.closedBody',
      ticket,
      `/portal/tickets/${n.ticketId}`,
    );
  }

  /** A push of a ticket with a fixed text: never its type, its channel or what was written. */
  private ticketPush(
    id: IdentityId,
    title: 'push.ticket.added' | 'push.ticket.closed',
    body: 'push.ticket.body' | 'push.ticket.closedBody',
    ticket: string,
    url: string,
  ): void {
    if (!this.d.push.enabled) return;
    this.d.push.later(() =>
      this.d.push.toPeople(
        [id],
        'ticket',
        (lang) => ({
          type: 'ticket',
          title: serverText(lang, title, { ticket }),
          body: serverText(lang, body),
          url,
        }),
        { ttlSeconds: TICKET_TTL_S, urgency: 'normal' },
      ),
    );
  }

  /** The people with a subscription who turned the staff pushes on: who may get a push `staff`. */
  private async staffSubscribers(): Promise<IdentityId[]> {
    const rows = await this.d.db
      .selectDistinct({ id: pushSubscriptions.identityId })
      .from(pushSubscriptions)
      .innerJoin(
        portalPrefs,
        and(eq(portalPrefs.identityId, pushSubscriptions.identityId), eq(portalPrefs.pushStaff, true)),
      );
    return rows.map((r) => r.id);
  }

  /**
   * A new ticket to the staff who see its channel and turned the staff pushes on: with or
   * without Discord (the page is in the portal), never its author, never its type or its text. The
   * overwrites of the channel decide, now: a report on a Moderator reaches the Admins only.
   */
  private async ticketStaffPush(n: Extract<Notice, { kind: 'ticket.opened' }>): Promise<void> {
    const chat = this.d.chat;
    if (chat === null) return;
    const view = await this.d.gateway().permissionView();
    const staff: IdentityId[] = [];
    for (const id of await this.staffSubscribers()) {
      if (id === n.authorId) continue;
      const check = await this.d.auth.resolve(id);
      if (!check.ok || !offersStaffPush(check.who.actor)) continue;
      if (chat.bridge.access.canView(view, viewerOf(check.who), n.channelId)) staff.push(id);
    }
    const ticket = ticketNumber(n.ticketId);
    await this.d.push.toPeople(
      staff,
      'staff',
      (lang) => ({
        type: 'staff',
        title: serverText(lang, 'push.ticketStaff.title', { ticket }),
        body: serverText(lang, 'push.ticket.body'),
        url: `/portal/tickets/${n.ticketId}`,
      }),
      { ttlSeconds: TICKET_TTL_S, urgency: 'normal' },
    );
  }

  /**
   * The staff of the alliance who want it: R4 and R5 of the alliance and the Admins, as PortalAuth sees
   * them now (with the portal closed only the Admins). The push opens a page of the portal that opens the panel through
   * the hand-off route, with or without Discord.
   */
  private async staffPush(n: Extract<Notice, { kind: 'request.new' }>): Promise<void> {
    const staff: IdentityId[] = [];
    for (const id of await this.staffSubscribers()) {
      if (id === n.identityId) continue;
      const check = await this.d.auth.resolve(id);
      if (check.ok && isStaffOf(check.who.actor, n.allianceId)) staff.push(id);
    }
    await this.d.push.toPeople(
      staff,
      'staff',
      (lang) => ({
        type: 'staff',
        title: serverText(lang, 'push.staff.title', { alliance: n.allianceTag }),
        body: serverText(lang, 'push.staff.body', { name: n.nickname }),
        url: '/portal/staff/requests',
      }),
      { ttlSeconds: REQUEST_TTL_S, urgency: 'normal' },
    );
  }

  /**
   * Who Discord pinged and has a subscription: the approved members of the alliances of the role, but who answered
   * No, Not going or Unavailable. The preference of `event` and the closed portal are looked at by
   * toPeople.
   */
  async eventRecipients(occurrenceId: number, allianceIds: readonly number[]): Promise<IdentityId[]> {
    if (allianceIds.length === 0) return [];
    const rows = await this.d.db
      .selectDistinct({ id: pushSubscriptions.identityId, option: eventRsvps.option })
      .from(pushSubscriptions)
      .innerJoin(
        members,
        and(
          eq(members.identityId, pushSubscriptions.identityId),
          eq(members.status, 'approved'),
          inArray(members.allianceId, [...allianceIds]),
        ),
      )
      .leftJoin(
        eventRsvps,
        and(
          eq(eventRsvps.identityId, pushSubscriptions.identityId),
          eq(eventRsvps.occurrenceId, occurrenceId),
        ),
      );
    const out = new Set<IdentityId>();
    for (const r of rows) if (r.option === null || optionState(r.option) !== 'notgoing') out.add(r.id);
    return [...out];
  }

  private async eventPush(n: Extract<Notice, { kind: 'event.reminder' }>): Promise<void> {
    const ids = await this.eventRecipients(n.occurrenceId, n.allianceIds);
    await this.d.push.toPeople(
      ids,
      'event',
      (lang) => ({
        type: 'event',
        title: cutText(soonText(lang, n.title, n.offsetMin), PUSH_TITLE_MAX),
        body: serverText(lang, 'push.event.body'),
        // One notification per occurrence on the phone (the tag of the service worker is the url).
        url: `/portal/events?o=${n.occurrenceId}`,
      }),
      {
        ttlSeconds: Math.max(EVENT_TTL_MIN_S, n.offsetMin * 60),
        urgency: 'high',
        topic: `occ-${n.occurrenceId}`,
      },
    );
  }
}
