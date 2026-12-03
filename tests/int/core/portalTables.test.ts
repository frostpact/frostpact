import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { identityLinkRequests, loginLinks, portalPrefs } from '../../../src/core/db/schema.ts';
import { portalPerson } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

describe('migration 0013: the tables of the portal', () => {
  it('keeps one link request and one set of choices per person, and drops them with the identity', async () => {
    const p = await portalPerson(db, 'ana');
    const later = new Date(Date.now() + 60_000);
    await db
      .insert(identityLinkRequests)
      .values({ identityId: p.id, discordUserId: '300000000000000001', expiresAt: later });
    await expect(
      db
        .insert(identityLinkRequests)
        .values({ identityId: p.id, discordUserId: '300000000000000002', expiresAt: later }),
    ).rejects.toThrow();
    await db.insert(portalPrefs).values({ identityId: p.id, language: 'ru' });
    await db
      .insert(loginLinks)
      .values({ tokenHash: 'h1', identityId: p.id, purpose: 'portal', expiresAt: later });
    await db.execute(sql`delete from identities where id = ${p.id}`);
    for (const t of [identityLinkRequests, portalPrefs, loginLinks]) {
      expect(await db.select().from(t)).toEqual([]);
    }
  });

  it('refuses a language the portal does not have', async () => {
    const p = await portalPerson(db, 'ana');
    await expect(
      db.execute(sql`insert into portal_prefs (identity_id, language) values (${p.id}, 'pl')`),
    ).rejects.toThrow();
  });
});
