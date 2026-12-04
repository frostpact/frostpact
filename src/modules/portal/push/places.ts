import { eq } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { forumPosts, suggestions, ticketParticipants, tickets } from '../../../core/db/schema.ts';
import type { PermissionView } from '../../../core/gateway/types.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import { isForumRow } from '../../bridge/kinds.ts';
import type { PortalChannelRow } from '../../bridge/repo.ts';
import { ticketNumber } from '../../tickets/render.ts';
import type { PortalLanguage } from '../api/types.ts';
import { serverText } from '../i18n/index.ts';

/** Where a message is, as a push names it and opens it. */
export type PushPlace =
  | { kind: 'linked'; channel: string; url: string }
  | { kind: 'ticket'; ticket: string; url: string; members: IdentityId[] }
  | { kind: 'suggestion'; suggestion: string; url: string }
  | { kind: 'forum'; forum: string; post: string; url: string };

/**
 * The place of a row of portal_channels: a channel of the chat by its name, a ticket only by its number (never the name of
 * its channel, which says the type) with its author and its added people, a thread by the number of its suggestion (never
 * its title nor its author, who may be anonymous), a post of a forum by its forum and its title. Null for the row of a forum, or a ticket or a suggestion that is gone.
 */
export async function pushPlace(
  db: Db,
  link: PortalChannelRow,
  view: PermissionView,
): Promise<PushPlace | null> {
  switch (link.kind) {
    case 'linked':
      return {
        kind: 'linked',
        channel: view.channels.get(link.channelId)?.name ?? '',
        url: `/portal/chat/${link.channelId}`,
      };
    case 'ticket': {
      const [t] = await db
        .select({ id: tickets.id, authorId: tickets.authorId })
        .from(tickets)
        .where(eq(tickets.channelId, link.channelId));
      if (!t) return null;
      const added = await db
        .select({ id: ticketParticipants.identityId })
        .from(ticketParticipants)
        .where(eq(ticketParticipants.ticketId, t.id));
      return {
        kind: 'ticket',
        ticket: ticketNumber(t.id),
        url: `/portal/tickets/${t.id}`,
        members: [...new Set([t.authorId, ...added.map((r) => r.id)])],
      };
    }
    case 'suggestion': {
      if (isForumRow(link)) return null;
      const [s] = await db
        .select({ id: suggestions.id })
        .from(suggestions)
        .where(eq(suggestions.threadId, link.channelId));
      return s ? { kind: 'suggestion', suggestion: `#${s.id}`, url: `/portal/suggestions/${s.id}` } : null;
    }
    case 'forum': {
      // The row of a forum has no messages: only its posts push.
      if (link.parentId === null) return null;
      const [p] = await db
        .select({ title: forumPosts.title })
        .from(forumPosts)
        .where(eq(forumPosts.threadId, link.channelId));
      return p
        ? {
            kind: 'forum',
            forum: view.channels.get(link.parentId)?.name ?? '',
            post: p.title,
            url: `/portal/chat/forum/${link.parentId}/${link.channelId}`,
          }
        : null;
    }
  }
}

/** The title of a mention or of a reply in a place (no uuid: maskUuids runs on it after). */
export function placeTitle(lang: PortalLanguage, place: PushPlace, reply: boolean, name: string): string {
  switch (place.kind) {
    case 'linked':
      return serverText(lang, reply ? 'push.reply.title' : 'push.mention.title', {
        name,
        channel: place.channel,
      });
    case 'ticket':
      return serverText(lang, reply ? 'push.reply.ticketTitle' : 'push.mention.ticketTitle', {
        name,
        ticket: place.ticket,
      });
    case 'suggestion':
      return serverText(lang, reply ? 'push.reply.suggestionTitle' : 'push.mention.suggestionTitle', {
        name,
        suggestion: place.suggestion,
      });
    case 'forum':
      // "#guides · Bear Trap": the forum and the title of the post, where a channel has its name.
      return serverText(lang, reply ? 'push.reply.title' : 'push.mention.title', {
        name,
        channel: `${place.forum} · ${place.post}`,
      });
  }
}
