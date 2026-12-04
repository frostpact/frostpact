import { describe, expect, it } from 'vitest';
import type { PostInfo } from '../../../src/core/gateway/types.ts';
import { planForumSync, postChanged } from '../../../src/modules/bridge/forumSync.ts';

const T0 = new Date('2026-12-01T10:00:00Z');
const listed = (id: string, over: Partial<PostInfo> = {}): PostInfo => ({
  id,
  forumId: 'f1',
  title: `Post ${id}`,
  ownerId: '200000000000000002',
  createdAt: T0,
  tagIds: [],
  locked: false,
  archived: false,
  pinned: false,
  archivedAt: null,
  ...over,
});
const known = (id: string, over: Partial<PostInfo> = {}) => {
  const p = listed(id, over);
  return {
    threadId: p.id,
    title: p.title,
    pinned: p.pinned,
    archived: p.archived,
    archivedAt: p.archivedAt,
    locked: p.locked,
    tagIds: p.tagIds,
  };
};

describe('the reading of a forum', () => {
  it('links the posts the portal lacks and updates the ones that changed, each once', () => {
    const plan = planForumSync(
      [known('1'), known('2'), known('3', { tagIds: ['a', 'b'] })],
      [
        listed('1'),
        listed('2', { title: 'Renamed' }),
        listed('3', { tagIds: ['b', 'a'] }),
        listed('4'),
        listed('4'),
      ],
      false,
    );
    expect(plan.link.map((p) => p.id)).toEqual(['4']);
    expect(plan.update.map((p) => p.id)).toEqual(['2']);
    expect(plan.check).toEqual([]);
  });

  it('checks the known posts it did not list only after a complete listing', () => {
    expect(planForumSync([known('1'), known('2')], [listed('1')], true).check).toEqual(['2']);
    expect(planForumSync([known('1'), known('2')], [listed('1')], false).check).toEqual([]);
  });

  it('sees a change in the title, the pin, the lock, the archive and its date, and the tags; not in their order', () => {
    const base = known('1', { tagIds: ['a', 'b'] });
    expect(postChanged(base, listed('1', { tagIds: ['b', 'a'] }))).toBe(false);
    expect(postChanged(base, listed('1', { tagIds: ['a'] }))).toBe(true);
    expect(postChanged(base, listed('1', { tagIds: ['a', 'b'], title: 'New' }))).toBe(true);
    expect(postChanged(base, listed('1', { tagIds: ['a', 'b'], pinned: true }))).toBe(true);
    expect(postChanged(base, listed('1', { tagIds: ['a', 'b'], locked: true }))).toBe(true);
    expect(postChanged(base, listed('1', { tagIds: ['a', 'b'], archived: true, archivedAt: T0 }))).toBe(true);
    const closed = known('1', { archived: true, archivedAt: T0 });
    expect(postChanged(closed, listed('1', { archived: true, archivedAt: new Date(T0.getTime() + 1) }))).toBe(
      true,
    );
    expect(postChanged(closed, listed('1', { archived: true, archivedAt: new Date(T0) }))).toBe(false);
  });
});
