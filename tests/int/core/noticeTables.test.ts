import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  calendarTokens,
  portalNotifications,
  portalPrefs,
  pushSubscriptions,
  webSessions,
} from '../../../src/core/db/schema.ts';
import { WebSessionStore, hashToken } from '../../../src/core/web/sessions.ts';
import { portalPerson } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const session = async (id: string) => {
  const token = await new WebSessionStore(db).create('portal', { kind: 'portal_member', id }, new Date());
  return hashToken(token);
};
const subscription = (identityId: string, sessionHash: string, extra: Record<string, unknown> = {}) =>
  db.insert(pushSubscriptions).values({
    identityId,
    sessionHash,
    endpoint: 'https://fcm.googleapis.com/fcm/send/a',
    p256dh: 'k',
    auth: 'a',
    ...extra,
  } as typeof pushSubscriptions.$inferInsert);

describe('migration 0015: the tables of the notices', () => {
  it('gives a row of portal_prefs with the identity only no language and the default pushes', async () => {
    const p = await portalPerson(db, 'ana');
    await db.insert(portalPrefs).values({ identityId: p.id });
    const [row] = await db.select().from(portalPrefs);
    expect(row).toMatchObject({
      language: null,
      pushMention: true,
      pushEvent: true,
      pushTicket: true,
      pushStaff: false,
    });
  });

  it('deletes a subscription with its session, keeps the endpoint unique and starts the failures at 0', async () => {
    const p = await portalPerson(db, 'ana');
    const hash = await session(p.id);
    await subscription(p.id, hash);
    const [row] = await db.select().from(pushSubscriptions);
    expect(row!.failures).toBe(0);
    await expect(subscription(p.id, hash)).rejects.toMatchObject({ cause: { code: '23505' } });
    await db.delete(webSessions).where(eq(webSessions.tokenHash, hash));
    expect(await db.select().from(pushSubscriptions)).toEqual([]);
  });

  it('keeps one calendar token per identity and a unique hash', async () => {
    const a = await portalPerson(db, 'ana');
    const b = await portalPerson(db, 'bob');
    await db.insert(calendarTokens).values({ identityId: a.id, tokenHash: 'h1' });
    await expect(
      db.insert(calendarTokens).values({ identityId: a.id, tokenHash: 'h2' }),
    ).rejects.toMatchObject({ cause: { code: '23505' } });
    await expect(
      db.insert(calendarTokens).values({ identityId: b.id, tokenHash: 'h1' }),
    ).rejects.toMatchObject({
      cause: { code: '23505' },
    });
  });

  it('refuses an unknown type of notification, defaults the params to {} and leaves read_at null', async () => {
    const p = await portalPerson(db, 'ana');
    await expect(
      db.insert(portalNotifications).values({ identityId: p.id, type: 'other' as 'approved' }),
    ).rejects.toMatchObject({ cause: { constraint: 'portal_notifications_type' } });
    await db.insert(portalNotifications).values({ identityId: p.id, type: 'approved' });
    const [row] = await db.select().from(portalNotifications);
    expect(row!.params).toEqual({});
    expect(row!.readAt).toBeNull();
  });

  it('deletes the rows of the three tables with the identity', async () => {
    const p = await portalPerson(db, 'ana');
    const hash = await session(p.id);
    await subscription(p.id, hash);
    await db.insert(calendarTokens).values({ identityId: p.id, tokenHash: 'h1' });
    await db.insert(portalNotifications).values({ identityId: p.id, type: 'silenced' });
    await db.execute(sql`delete from identities where id = ${p.id}`);
    for (const t of [pushSubscriptions, calendarTokens, portalNotifications]) {
      expect(await db.select().from(t)).toEqual([]);
    }
  });

  it('checks the four languages in the three tables and lets NULL pass', async () => {
    const p = await portalPerson(db, 'ana');
    const hash = await session(p.id);
    const bad = 'xx' as 'en';
    await expect(subscription(p.id, hash, { language: bad })).rejects.toMatchObject({
      cause: { constraint: 'push_subscriptions_language' },
    });
    await expect(
      db.insert(calendarTokens).values({ identityId: p.id, tokenHash: 'h', language: bad }),
    ).rejects.toMatchObject({ cause: { constraint: 'calendar_tokens_language' } });
    await expect(db.insert(portalPrefs).values({ identityId: p.id, language: bad })).rejects.toMatchObject({
      cause: { constraint: 'portal_prefs_language' },
    });
    await subscription(p.id, hash, { language: null });
    await db.insert(calendarTokens).values({ identityId: p.id, tokenHash: 'h', language: null });
    await db.insert(portalPrefs).values({ identityId: p.id, language: null });
  });
});
