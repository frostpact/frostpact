import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bridgeMessages, forumPosts, portalChannels } from '../../../src/core/db/schema.ts';
import { searchTextOf, type NewForumPost } from '../../../src/modules/bridge/forumPosts.ts';
import { BridgeRepo } from '../../../src/modules/bridge/repo.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
// A second connection pool: the transaction that holds a lock while the repo (on the first) waits for it.
const other = openTestDb();
afterAll(async () => {
  await other.close();
  await handle.close();
});
beforeEach(() => truncateAll(db));

const FORUM = '310000000000000001';
const AT = new Date('2026-12-01T10:00:00Z');
const repo = new BridgeRepo(db);
const linkForum = () =>
  repo.insertChannel({
    channelId: FORUM,
    kind: 'forum',
    parentId: null,
    webhookId: 'w1',
    webhookTokenEnc: 'v1.x',
    linkedBy: null,
    linkedAt: AT,
  });
const place = (channelId: string) => ({
  channelId,
  kind: 'forum' as const,
  parentId: FORUM,
  webhookId: 'w1',
  webhookTokenEnc: 'v1.x',
  linkedBy: null,
  linkedAt: AT,
});
const postOf = (title: string, extra: Partial<NewForumPost> = {}): NewForumPost => ({
  forumId: FORUM,
  title,
  ownerDiscordId: '200000000000000002',
  ownerIdentityId: null,
  createdAt: AT,
  archivedAt: null,
  pinned: false,
  archived: false,
  locked: false,
  tagIds: [],
  historyLoaded: false,
  searchText: searchTextOf(title, ''),
  ...extra,
});

describe('ForumPostRepo', () => {
  it('writes a post with its place only while its forum is linked, and only once', async () => {
    expect(await repo.forumPosts.insert(place('1001'), postOf('Bear Trap'))).toBe(false);
    expect(await db.select().from(portalChannels)).toEqual([]);
    await linkForum();
    expect(await repo.forumPosts.insert(place('1001'), postOf('Bear Trap'))).toBe(true);
    expect(await repo.forumPosts.insert(place('1001'), postOf('Bear Trap again'))).toBe(false);
    expect(await repo.forumPosts.get('1001')).toMatchObject({
      threadId: '1001',
      forumId: FORUM,
      title: 'Bear Trap',
    });
    expect((await repo.forumPosts.ofForum(FORUM)).map((p) => p.threadId)).toEqual(['1001']);
    expect(await repo.forumPosts.get('1002')).toBeNull();
  });

  it('takes the posts away with their forum in one go, and says which', async () => {
    await linkForum();
    await repo.forumPosts.insert(place('1001'), postOf('A'));
    await repo.forumPosts.insert(place('1002'), postOf('B'));
    expect((await repo.deleteForum(FORUM)).sort()).toEqual(['1001', '1002']);
    expect(await db.select().from(portalChannels)).toEqual([]);
    expect(await db.select().from(forumPosts)).toEqual([]);
    // The forum is gone: a post that arrives late finds nowhere to go.
    expect(await repo.forumPosts.insert(place('1003'), postOf('C'))).toBe(false);
  });

  it('keeps the state Discord gives, and the search text of the title and the first message', async () => {
    await linkForum();
    await repo.forumPosts.insert(place('1001'), postOf('Bear Trap'));
    await db.insert(bridgeMessages).values([
      { channelId: '1001', discordMessageId: '1001', content: 'Rally at the trap at 20:00', createdAt: AT },
      { channelId: '1001', discordMessageId: '1002', content: 'Not the first one', createdAt: AT },
    ]);
    await repo.forumPosts.setState('1001', {
      title: 'Bêar Trap',
      pinned: true,
      archived: true,
      archivedAt: AT,
      locked: true,
      tagIds: ['7'],
    });
    await repo.forumPosts.refreshSearch('1001');
    expect(await repo.forumPosts.get('1001')).toMatchObject({
      title: 'Bêar Trap',
      pinned: true,
      archived: true,
      archivedAt: AT,
      locked: true,
      tagIds: ['7'],
      searchText: 'bear trap\nrally at the trap at 20:00',
    });
    await db.delete(bridgeMessages).where(eq(bridgeMessages.discordMessageId, '1001'));
    await repo.forumPosts.refreshSearch('1001');
    expect((await repo.forumPosts.get('1001'))?.searchText).toBe('bear trap\n');
  });

  it('names the posts the catch-up of a start leaves alone: archived, or with their first message only', async () => {
    await linkForum();
    await repo.forumPosts.insert(place('1001'), postOf('Loaded', { historyLoaded: true }));
    await repo.forumPosts.insert(place('1002'), postOf('First only'));
    await repo.forumPosts.insert(
      place('1003'),
      postOf('Closed', { historyLoaded: true, archived: true, archivedAt: AT }),
    );
    expect([...(await repo.forumPosts.idleIds())].sort()).toEqual(['1002', '1003']);
    await repo.forumPosts.setHistoryLoaded('1002');
    expect([...(await repo.forumPosts.idleIds())]).toEqual(['1003']);
  });

  describe('the locks between linking a post and unlinking its forum', () => {
    /** Until a statement of another connection waits for a lock (bounded: no fixed sleep). */
    const untilBlocked = async () => {
      for (let i = 0; i < 200; i++) {
        const res = await db.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if ((res.rows[0]?.n ?? 0) > 0) return;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error('no statement is waiting for a lock');
    };

    it('an unlink that finds a post being linked waits for it and takes it too', async () => {
      await linkForum();
      let unlink: Promise<string[]> | undefined;
      await other.db.transaction(async (tx) => {
        // The post being linked holds the row of its forum (shared) until it commits.
        await tx
          .select({ id: portalChannels.channelId })
          .from(portalChannels)
          .where(eq(portalChannels.channelId, FORUM))
          .for('share');
        unlink = repo.deleteForum(FORUM);
        // Swallowed here, awaited below: a rejection must not go unhandled while the transaction runs.
        unlink.catch(() => undefined);
        await untilBlocked();
        await tx.insert(portalChannels).values(place('1001'));
        await tx.insert(forumPosts).values({ ...postOf('Bear Trap'), threadId: '1001' });
      });
      expect(await unlink).toEqual(['1001']);
      expect(await db.select().from(portalChannels)).toEqual([]);
      expect(await db.select().from(forumPosts)).toEqual([]);
    });

    it('a post that finds its forum being unlinked waits and finds nowhere to go', async () => {
      await linkForum();
      let linking: Promise<boolean> | undefined;
      await other.db.transaction(async (tx) => {
        await tx
          .select({ id: portalChannels.channelId })
          .from(portalChannels)
          .where(eq(portalChannels.channelId, FORUM))
          .for('update');
        await tx.delete(portalChannels).where(eq(portalChannels.channelId, FORUM));
        linking = repo.forumPosts.insert(place('1001'), postOf('Bear Trap'));
        linking.catch(() => undefined);
        await untilBlocked();
      });
      expect(await linking).toBe(false);
      expect(await db.select().from(portalChannels)).toEqual([]);
      expect(await db.select().from(forumPosts)).toEqual([]);
    });
  });
});
