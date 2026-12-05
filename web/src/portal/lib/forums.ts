import type { InfiniteData } from '@tanstack/react-query';
import type {
  PortalChannel,
  PortalForum,
  PortalForumPost,
  PortalForumPostPage,
  PortalForumSort,
  PortalForumView,
} from '@api/portal';

/** What the list of the posts of a forum asks the server. */
export interface ForumFilters {
  sort: PortalForumSort;
  /** Posts with at least one of these tags; empty: any. */
  tags: string[];
  /** The text searched, trimmed; '' for none. */
  q: string;
}

/** The order and the view a person chose for a forum on this browser; null: the forum's. */
export interface ForumChoice {
  sort: PortalForumSort | null;
  view: PortalForumView | null;
}

const NO_CHOICE: ForumChoice = { sort: null, view: null };
const SORTS: readonly string[] = ['activity', 'created'];
const VIEWS: readonly string[] = ['list', 'gallery'];
const choiceKey = (forumId: string) => `portal-forum:${forumId}`;

export const forumPath = (forumId: string) => `/chat/forum/${encodeURIComponent(forumId)}`;
export const postPath = (forumId: string, postId: string) =>
  `${forumPath(forumId)}/${encodeURIComponent(postId)}`;
export const newPostPath = (forumId: string) => `${forumPath(forumId)}/new`;
/** Where a row of the Chat leads: a forum to its page, any other place to its conversation. */
export const channelPath = (c: Pick<PortalChannel, 'id' | 'kind'>) =>
  c.kind === 'forum' ? forumPath(c.id) : `/chat/${encodeURIComponent(c.id)}`;

/** The cursor of the server does not carry the sort: every page request, with or without a cursor, sends it. */
export function forumPostsPath(forumId: string, f: ForumFilters, cursor: string | null): string {
  const q = new URLSearchParams({ sort: f.sort });
  if (f.tags.length > 0) q.set('tags', f.tags.join(','));
  if (f.q !== '') q.set('q', f.q);
  if (cursor !== null) q.set('cursor', cursor);
  return `/api/portal/forums/${encodeURIComponent(forumId)}/posts?${q.toString()}`;
}

/** The choice saved for a forum; nothing when the storage is blocked or holds something else. */
export function readForumChoice(forumId: string): ForumChoice {
  try {
    const raw = localStorage.getItem(choiceKey(forumId));
    if (raw === null) return NO_CHOICE;
    const saved = JSON.parse(raw) as { sort?: unknown; view?: unknown };
    const sort =
      typeof saved.sort === 'string' && SORTS.includes(saved.sort) ? (saved.sort as PortalForumSort) : null;
    const view =
      typeof saved.view === 'string' && VIEWS.includes(saved.view) ? (saved.view as PortalForumView) : null;
    return { sort, view };
  } catch {
    return NO_CHOICE;
  }
}

export function saveForumChoice(forumId: string, choice: ForumChoice): void {
  try {
    localStorage.setItem(choiceKey(forumId), JSON.stringify(choice));
  } catch {
    // Storage blocked: the choice lasts while the page is open.
  }
}

export const shownSort = (forum: Pick<PortalForum, 'defaultSort'>, choice: ForumChoice): PortalForumSort =>
  choice.sort ?? forum.defaultSort;

/** A media channel is always a gallery, as on Discord. */
export const shownView = (
  forum: Pick<PortalForum, 'type' | 'defaultView'>,
  choice: ForumChoice,
): PortalForumView => (forum.type === 'media' ? 'gallery' : (choice.view ?? forum.defaultView));

export function toggleTag(tags: readonly string[], id: string): string[] {
  return tags.includes(id) ? tags.filter((t) => t !== id) : [...tags, id];
}

/**
 * The posts of the loaded pages in order, the pinned one (first page only) on top. A post shows once: by activity,
 * one that gets a message while the pages load can come on two of them, and the first place is kept.
 */
export function forumItems(
  data: InfiniteData<PortalForumPostPage, string | null> | undefined,
): PortalForumPost[] {
  const pages = data?.pages ?? [];
  const pinned = pages[0]?.pinned ?? null;
  const seen = new Set<string>();
  const items: PortalForumPost[] = [];
  for (const post of [...(pinned === null ? [] : [pinned]), ...pages.flatMap((p) => p.posts)]) {
    if (seen.has(post.id)) continue;
    seen.add(post.id);
    items.push(post);
  }
  return items;
}
