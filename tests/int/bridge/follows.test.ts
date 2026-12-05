import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { forumPosts, portalChannels, portalFollows } from '../../../src/core/db/schema.ts';
import { BridgeRepo } from '../../../src/modules/bridge/repo.ts';
import { portalPerson } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const FORUM = '310000000000000001';
const POST = '310000000000000002';

async function setup() {
  for (const [channelId, parentId] of [
    [FORUM, null],
    [POST, FORUM],
  ] as const) {
    await db
      .insert(portalChannels)
      .values({ channelId, kind: 'forum', parentId, webhookId: 'w1', webhookTokenEnc: 'v1.x.y.z' });
  }
  const sasha = await portalPerson(db, 'sasha');
  const olga = await portalPerson(db, 'olga');
  return { repo: new BridgeRepo(db), sasha, olga };
}

describe('FollowRepo', () => {
  it('follows and stops following, the same change twice changing nothing', async () => {
    const { repo, sasha, olga } = await setup();
    await repo.follows.set(sasha.id, POST, true);
    await repo.follows.set(sasha.id, POST, true);
    await repo.follows.set(sasha.id, FORUM, true);
    await repo.follows.set(olga.id, POST, true);
    expect(await repo.follows.followed(sasha.id)).toEqual(new Set([POST, FORUM]));
    expect(new Set(await repo.follows.followers(POST))).toEqual(new Set([sasha.id, olga.id]));
    await repo.follows.set(sasha.id, POST, false);
    await repo.follows.set(sasha.id, POST, false);
    expect(await repo.follows.followers(POST)).toEqual([olga.id]);
    expect(await repo.follows.followed(olga.id)).toEqual(new Set([POST]));
  });
});

describe('BridgeRepo.eraseIdentity and the forums', () => {
  it('takes away the follows of the person and their authorship of posts, nothing of the others', async () => {
    const { repo, sasha, olga } = await setup();
    await db.insert(forumPosts).values({
      threadId: POST,
      forumId: FORUM,
      title: 'Bear Trap',
      ownerIdentityId: sasha.id,
      createdAt: new Date('2026-12-01T10:00:00Z'),
    });
    await repo.follows.set(sasha.id, POST, true);
    await repo.follows.set(olga.id, FORUM, true);
    await repo.eraseIdentity(sasha.id);
    expect(await db.select({ id: portalFollows.identityId }).from(portalFollows)).toEqual([{ id: olga.id }]);
    const [post] = await db.select().from(forumPosts).where(eq(forumPosts.threadId, POST));
    expect(post?.ownerIdentityId).toBeNull();
  });
});
