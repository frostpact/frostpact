import type { GuildGateway, PostInfo } from '../../core/gateway/types.ts';

/** The archived posts Discord gives in one page, at most. */
export const ARCHIVED_PAGE = 100;

/**
 * The archived posts of a forum, the latest archived first, page after page: all of them, or with `since` until a
 * page reaches a post archived before then (the ones after it were seen by the reading that `since` is the start of).
 */
export async function archivedPosts(
  gateway: GuildGateway,
  forumId: string,
  since: Date | null,
): Promise<PostInfo[]> {
  const out: PostInfo[] = [];
  let before: Date | undefined;
  for (;;) {
    const { posts, hasMore } = await gateway.listArchivedPosts(forumId, {
      ...(before === undefined ? {} : { before }),
      limit: ARCHIVED_PAGE,
    });
    out.push(...posts);
    const last = posts.at(-1);
    if (!hasMore || last?.archivedAt == null) return out;
    if (since !== null && last.archivedAt < since) return out;
    // A page that does not go back in time would be asked for again and again.
    if (before !== undefined && last.archivedAt >= before) return out;
    before = last.archivedAt;
  }
}

/** Each post once, as first seen: an active post that Discord archived between two requests stays the active one. */
export function uniquePosts(posts: readonly PostInfo[]): PostInfo[] {
  const seen = new Set<string>();
  const out: PostInfo[] = [];
  for (const p of posts) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

/** Every post of a forum: its active ones (one request for the whole server), then the archived ones (see archivedPosts). */
export async function listForumPosts(
  gateway: GuildGateway,
  forumId: string,
  since: Date | null,
): Promise<PostInfo[]> {
  const active = (await gateway.listActiveThreads()).filter((p) => p.forumId === forumId);
  return uniquePosts([...active, ...(await archivedPosts(gateway, forumId, since))]);
}
