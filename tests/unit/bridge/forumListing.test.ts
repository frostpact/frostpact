import { describe, expect, it, vi } from 'vitest';
import type { GuildGateway, PostInfo } from '../../../src/core/gateway/types.ts';
import { archivedPosts, listForumPosts, uniquePosts } from '../../../src/modules/bridge/forumListing.ts';

const T0 = Date.parse('2026-12-01T10:00:00Z');
const post = (id: string, over: Partial<PostInfo> = {}): PostInfo => ({
  id,
  forumId: 'f1',
  title: `Post ${id}`,
  ownerId: '200000000000000002',
  createdAt: new Date(T0),
  tagIds: [],
  locked: false,
  archived: false,
  pinned: false,
  archivedAt: null,
  ...over,
});
/** Archived `minutes` minutes after T0. */
const closed = (id: string, minutes: number) =>
  post(id, { archived: true, archivedAt: new Date(T0 + minutes * 60_000) });

/** A gateway that answers the archived posts in pages of `size`, the latest archived first, as Discord does. */
function gatewayWith(archived: PostInfo[], active: PostInfo[] = [], size = 2) {
  const sorted = [...archived].sort(
    (a, b) => (b.archivedAt?.getTime() ?? 0) - (a.archivedAt?.getTime() ?? 0),
  );
  const listArchivedPosts = vi.fn(async (_forumId: string, opts: { before?: Date; limit: number }) => {
    const rest = sorted.filter(
      (p) => opts.before === undefined || (p.archivedAt?.getTime() ?? 0) < opts.before.getTime(),
    );
    return { posts: rest.slice(0, size), hasMore: rest.length > size };
  });
  const listActiveThreads = vi.fn(async () => active);
  return { gateway: { listArchivedPosts, listActiveThreads } as unknown as GuildGateway, listArchivedPosts };
}

describe('the posts of a forum read from Discord', () => {
  it('reads every page of the archived posts, each from the archive date of the last one', async () => {
    const all = [closed('1', 1), closed('2', 2), closed('3', 3), closed('4', 4), closed('5', 5)];
    const { gateway, listArchivedPosts } = gatewayWith(all);
    expect((await archivedPosts(gateway, 'f1', null)).map((p) => p.id)).toEqual(['5', '4', '3', '2', '1']);
    expect(listArchivedPosts).toHaveBeenCalledTimes(3);
    expect(listArchivedPosts.mock.calls[1]?.[1]).toEqual({ before: new Date(T0 + 4 * 60_000), limit: 100 });
  });

  it('stops at the first page that reaches a post archived before `since`', async () => {
    const all = [closed('1', 1), closed('2', 2), closed('3', 3), closed('4', 4), closed('5', 5)];
    const { gateway, listArchivedPosts } = gatewayWith(all);
    const since = new Date(T0 + 4.5 * 60_000);
    expect((await archivedPosts(gateway, 'f1', since)).map((p) => p.id)).toEqual(['5', '4']);
    expect(listArchivedPosts).toHaveBeenCalledOnce();
  });

  it('stops when a page does not go back in time, instead of asking for it again and again', async () => {
    let calls = 0;
    const listArchivedPosts = vi.fn(async () => {
      if (++calls > 3) throw new Error('the same page again and again');
      // Discord says there is more, but the last post of the page is archived at the `before` of the request.
      return { posts: [closed('1', 1)], hasMore: true };
    });
    const gateway = { listArchivedPosts } as unknown as GuildGateway;
    expect(uniquePosts(await archivedPosts(gateway, 'f1', null)).map((p) => p.id)).toEqual(['1']);
    expect(listArchivedPosts).toHaveBeenCalledTimes(2);
  });

  it('keeps each post once, the first time it is seen', () => {
    expect(uniquePosts([post('1'), post('2'), closed('1', 1)]).map((p) => [p.id, p.archived])).toEqual([
      ['1', false],
      ['2', false],
    ]);
  });

  it('lists the active posts of the forum, then its archived ones', async () => {
    const { gateway } = gatewayWith([closed('3', 3)], [post('1'), post('2', { forumId: 'f2' })]);
    expect((await listForumPosts(gateway, 'f1', null)).map((p) => p.id)).toEqual(['1', '3']);
  });
});
