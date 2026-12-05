import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { identities, portalChannels, portalFollows } from '../../../src/core/db/schema.ts';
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

describe('migration 0023: who follows a post or a forum', () => {
  it('keeps one row per person and place, with its time, and indexes the place', async () => {
    await place(FORUM, null);
    await place(POST, FORUM);
    const sasha = await portalPerson(db, 'sasha');
    await db.insert(portalFollows).values({ identityId: sasha.id, channelId: POST });
    await expect(
      db.insert(portalFollows).values({ identityId: sasha.id, channelId: POST }),
    ).rejects.toThrow();
    const [row] = await db.select().from(portalFollows);
    expect(row?.createdAt).toBeInstanceOf(Date);
    const indexes = await db.execute<{ indexname: string }>(
      sql`select indexname from pg_indexes where tablename = 'portal_follows'`,
    );
    expect(indexes.rows.map((r) => r.indexname)).toContain('portal_follows_channel');
  });

  it('goes with the place and with the person', async () => {
    await place(FORUM, null);
    await place(POST, FORUM);
    const sasha = await portalPerson(db, 'sasha');
    const olga = await portalPerson(db, 'olga');
    await db.insert(portalFollows).values([
      { identityId: sasha.id, channelId: POST },
      { identityId: sasha.id, channelId: FORUM },
      { identityId: olga.id, channelId: FORUM },
    ]);
    await db.delete(portalChannels).where(eq(portalChannels.channelId, POST));
    expect(await db.select().from(portalFollows)).toHaveLength(2);
    await db.delete(identities).where(eq(identities.id, olga.id));
    expect(await db.select({ c: portalFollows.channelId }).from(portalFollows)).toEqual([{ c: FORUM }]);
  });
});
