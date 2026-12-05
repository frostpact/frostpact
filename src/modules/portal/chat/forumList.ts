import type { ForumAbilities } from '../../../core/discordPermissions.ts';
import type { ForumInfo } from '../../../core/gateway/types.ts';
import type { Viewer } from '../../bridge/access.ts';
import type { ForumPostRow } from '../../bridge/forumPosts.ts';
import { INLINE_TYPES, MAX_PROXY_BYTES } from '../../bridge/media.ts';
import type { BridgeMessageRow, UnreadCount } from '../../bridge/repo.ts';
import type { PortalForumSort, PortalForumView, PortalNames } from '../api/types.ts';
import { pushExcerpt } from '../push/excerpt.ts';

/** The counts of a forum in the Chat: the unread messages and the mentions of its posts, and the newest message of all. */
export function sumCounts(counts: Iterable<UnreadCount | undefined>): UnreadCount {
  let unread = 0;
  let mentions = 0;
  let lastId: number | null = null;
  for (const c of counts) {
    if (c === undefined) continue;
    unread += c.unread;
    mentions += c.mentions;
    if (c.lastId !== null && (lastId === null || c.lastId > lastId)) lastId = c.lastId;
  }
  return { unread, mentions, lastId };
}

/** The characters of the excerpt of a post in the list of its forum. */
export const POST_EXCERPT = 150;
/** `<ms>.<id>`: the value of the order of the last post of a page, in milliseconds, and its id. */
const MAX_CURSOR_MS = 253_402_300_799_999;
const CURSOR = /^(\d{1,15})\.(\d{1,20})$/;

export function encodeCursor(at: Date, id: string): string {
  return `${at.getTime()}.${id}`;
}

/** Null for anything encodeCursor did not write: the route answers 400. */
export function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const m = CURSOR.exec(cursor);
  if (!m) return null;
  const ms = Number(m[1]);
  // The last millisecond of the year 9999: past it ISO writes a year Postgres does not read.
  return ms > MAX_CURSOR_MS ? null : { at: new Date(ms), id: m[2] ?? '' };
}

/** The order of the forum on Discord; without one, the recent activity (what Discord shows). */
export function defaultSort(info: Pick<ForumInfo, 'sortOrder'> | null): PortalForumSort {
  return info?.sortOrder ?? 'activity';
}

/** A media channel is a gallery; a forum, its view on Discord, else a list. */
export function defaultView(
  type: 'forum' | 'media',
  info: Pick<ForumInfo, 'layout'> | null,
): PortalForumView {
  return type === 'media' || info?.layout === 'gallery' ? 'gallery' : 'list';
}

/** About 150 characters of the first message, as a push shows a message (names, no markdown, no uuid). */
export function postExcerpt(
  first: Pick<BridgeMessageRow, 'content'> | undefined,
  names: PortalNames,
): string {
  return first === undefined ? '' : pushExcerpt(first.content, names, POST_EXCERPT);
}

/** The first picture of the first message through the media cache, else the image of its first card with one. */
export function postImage(
  first: Pick<BridgeMessageRow, 'id' | 'attachments' | 'embeds'> | undefined,
): string | null {
  if (first === undefined) return null;
  const media = (attachmentId: string) => `/media/a/${first.id}/${attachmentId}`;
  const picture = first.attachments.find(
    (a) => INLINE_TYPES.has(a.contentType ?? '') && a.size <= MAX_PROXY_BYTES,
  );
  if (picture) return media(picture.id);
  const card = first.embeds.find((e) => e.imageAttachment !== null);
  return card?.imageAttachment ? media(card.imageAttachment) : null;
}

/**
 * What a person may do to a post: `edit` (title, tags, close and open) as its author (made from the portal by them, or on
 * Discord with their account) or as a moderator, `moderate` (pin, lock, delete, moderated tags). A locked post is the
 * moderators' only; a timeout of Discord takes everything away.
 */
export function postAbilities(
  post: Pick<ForumPostRow, 'ownerIdentityId' | 'ownerDiscordId' | 'locked'>,
  viewer: Pick<Viewer, 'identityId' | 'discordUserId'>,
  forum: Pick<ForumAbilities, 'moderate'>,
  timedOut: boolean,
): { author: boolean; edit: boolean; moderate: boolean } {
  const author =
    post.ownerIdentityId === viewer.identityId ||
    (post.ownerDiscordId !== null && post.ownerDiscordId === viewer.discordUserId);
  const moderate = forum.moderate && !timedOut;
  return { author, edit: moderate || (author && !post.locked && !timedOut), moderate };
}
