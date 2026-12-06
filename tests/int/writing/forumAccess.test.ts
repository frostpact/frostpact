import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { forumForMember } from '../../../src/modules/writing/forumAccess.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { forumEnv } from '../helpers/forumEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

describe('forumForMember', () => {
  it('lets a member create posts where Discord lets them, with the tags they may choose', async () => {
    const e = await forumEnv(db);
    const town = await e.makeForum('town', { posts: true });
    const guides = await e.makeForum('guides');
    await e.gw.setForumTags(town.id, [
      { name: 'Events', moderated: false },
      { name: 'Staff', moderated: true },
    ]);
    await e.linkForum(town.id);
    const deps = { gateway: () => e.gw, repo: e.bridge.repo };
    const there = await forumForMember(deps, PERSONAS.vik.id, town.id, e.clock.now);
    expect(there).toMatchObject({ createPost: true, linked: true, tags: [{ name: 'Events' }] });
    expect(await forumForMember(deps, PERSONAS.vik.id, guides.id, e.clock.now)).toMatchObject({
      createPost: false,
      linked: false,
    });
    expect(await forumForMember(deps, PERSONAS.vik.id, '999', e.clock.now)).toBeNull();
  });

  it('gives an Admin every tag and nothing to someone timed out', async () => {
    const e = await forumEnv(db);
    const town = await e.makeForum('town', { posts: true });
    const deps = { gateway: () => e.gw, repo: e.bridge.repo };
    expect((await forumForMember(deps, PERSONAS.root.id, town.id, e.clock.now))?.createPost).toBe(true);
    const member = await e.role('member', e.elm.id);
    e.gw.addMember('500000000000000099', {
      roleIds: [member],
      timeoutUntil: new Date(e.clock.now.getTime() + 60_000),
    });
    expect((await forumForMember(deps, '500000000000000099', town.id, e.clock.now))?.createPost).toBe(false);
  });
});
