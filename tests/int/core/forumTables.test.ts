import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { forumPosts, identities, portalChannels } from '../../../src/core/db/schema.ts';
import { portalPerson } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const FORUM = '310000000000000001';
const POST = '310000000000000002';
const place = (channelId: string, parentId: string | null) =>
  db
    .insert(portalChannels)
    .values({ channelId, kind: 'forum', parentId, webhookId: 'w1', webhookTokenEnc: 'v1.x.y.z' });
const post = (extra: Partial<typeof forumPosts.$inferInsert> = {}) =>
  db
    .insert(forumPosts)
    .values({
      threadId: POST,
      forumId: FORUM,
      title: 'Bear Trap',
      createdAt: new Date('2026-12-01T10:00:00Z'),
      ...extra,
    })
    .returning();

describe('migration 0022: the posts of the linked forums', () => {
  it('takes the kind forum for a forum and for its posts, and indexes the parent', async () => {
    await place(FORUM, null);
    await place(POST, FORUM);
    const rows = await db.select().from(portalChannels).orderBy(portalChannels.channelId);
    expect(rows.map((r) => [r.kind, r.parentId])).toEqual([
      ['forum', null],
      ['forum', FORUM],
    ]);
    const indexes = await db.execute<{ indexname: string }>(
      sql`select indexname from pg_indexes where tablename = 'portal_channels'`,
    );
    expect(indexes.rows.map((r) => r.indexname)).toContain('portal_channels_parent');
  });

  it('still refuses a kind it does not know', async () => {
    // The CHECK portal_channels_kind: drizzle wraps the error of Postgres, so only the refusal is checked.
    await expect(
      db.execute(
        sql`insert into portal_channels (channel_id, kind, webhook_id, webhook_token_enc) values (${FORUM}, 'thread', 'w', 'v')`,
      ),
    ).rejects.toThrow();
  });

  it('gives a post its defaults and deletes it with the row of its place', async () => {
    await place(FORUM, null);
    await place(POST, FORUM);
    const [row] = await post();
    expect(row).toMatchObject({
      ownerDiscordId: null,
      ownerIdentityId: null,
      archivedAt: null,
      pinned: false,
      archived: false,
      locked: false,
      tagIds: [],
      historyLoaded: false,
      searchText: '',
    });
    await db.delete(portalChannels).where(eq(portalChannels.channelId, POST));
    expect(await db.select().from(forumPosts)).toEqual([]);
  });

  it('refuses a post without its place, and keeps it with no person when its identity goes', async () => {
    await expect(post()).rejects.toThrow();
    const ana = await portalPerson(db, 'ana');
    await place(FORUM, null);
    await place(POST, FORUM);
    await post({ ownerIdentityId: ana.id });
    await db.delete(identities).where(eq(identities.id, ana.id));
    const [kept] = await db.select().from(forumPosts);
    expect(kept?.ownerIdentityId).toBeNull();
  });
});
