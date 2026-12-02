import pino from 'pino';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { webSessions } from '../../../src/core/db/schema.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import {
  hashToken,
  PURGE_SESSIONS_JOB,
  registerSessionPurge,
  WebSessionStore,
} from '../../../src/core/web/sessions.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const T0 = new Date('2026-12-01T10:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const PERSON = testIdentity('portal:ana');
const STAFF = '200000000000000004';
const dax = { kind: 'discord', id: '200000000000000004' } as const;

describe('WebSessionStore', () => {
  it('gives out a random token once and stores only its SHA-256', async () => {
    const store = new WebSessionStore(db);
    const token = await store.create('admin', dax, T0);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = await db.select().from(webSessions);
    expect(rows).toEqual([
      {
        tokenHash: hashToken(token),
        area: 'admin',
        subjectKind: 'discord',
        subjectId: dax.id,
        createdAt: T0,
        lastSeenAt: T0,
        expiresAt: at(7 * DAY),
        device: null,
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('resolves a token only in its area and before it expires', async () => {
    const store = new WebSessionStore(db);
    const token = await store.create('admin', dax, T0);
    expect(await store.resolve('admin', token, at(MINUTE))).toMatchObject({ subject: dax, area: 'admin' });
    expect(await store.resolve('portal', token, at(MINUTE))).toBeNull();
    expect(await store.resolve('admin', 'not-a-token', at(MINUTE))).toBeNull();
    expect(await store.resolve('admin', '', at(MINUTE))).toBeNull();
    expect(await store.resolve('admin', token, at(7 * DAY))).toBeNull();
  });

  it('slides the session only after 5 minutes, and never past 30 days from its creation', async () => {
    const store = new WebSessionStore(db);
    const token = await store.create('admin', dax, T0);
    const first = await store.resolve('admin', token, at(4 * MINUTE));
    if (!first) throw new Error('no session');
    expect(await store.touch(token, first, at(4 * MINUTE))).toBeNull();
    const slid = await store.touch(token, first, at(6 * MINUTE));
    expect(slid?.expiresAt).toEqual(at(6 * MINUTE + 7 * DAY));
    // Used every 6 days: still alive on day 29, gone on day 30.
    let session = slid;
    for (let day = 6; day <= 24; day += 6) {
      const now = at(day * DAY);
      const current = await store.resolve('admin', token, now);
      if (!current) throw new Error(`session gone on day ${day}`);
      session = (await store.touch(token, current, now)) ?? current;
    }
    expect(session?.expiresAt).toEqual(at(30 * DAY));
    expect(await store.resolve('admin', token, at(29 * DAY))).not.toBeNull();
    expect(await store.resolve('admin', token, at(30 * DAY))).toBeNull();
  });

  it('refuses and purges a session older than 30 days whose expiry is still ahead', async () => {
    const store = new WebSessionStore(db);
    // Rows written as they are: the expiry alone would keep them alive, only created_at ends the old one.
    const row = (token: string, createdAt: Date) => ({
      tokenHash: hashToken(token),
      area: 'admin' as const,
      subjectKind: 'discord' as const,
      subjectId: dax.id,
      createdAt,
      lastSeenAt: at(-MINUTE),
      expiresAt: at(6 * DAY),
    });
    await db
      .insert(webSessions)
      .values([row('old-token', at(-30 * DAY - MINUTE)), row('young-token', at(-29 * DAY))]);
    expect(await store.resolve('admin', 'old-token', T0)).toBeNull();
    expect(await store.resolve('admin', 'young-token', T0)).toMatchObject({ subject: dax });
    expect(await store.purgeExpired(T0)).toBe(1);
    expect((await db.select().from(webSessions)).map((r) => r.tokenHash)).toEqual([hashToken('young-token')]);
  });

  it('keeps the 10 newest sessions of a subject', async () => {
    const store = new WebSessionStore(db);
    const tokens: string[] = [];
    for (let i = 0; i < 11; i++) tokens.push(await store.create('admin', dax, at(i * MINUTE)));
    await store.create('admin', { kind: 'discord', id: '200000000000000005' }, at(20 * MINUTE));
    expect(await store.resolve('admin', tokens[0] ?? '', at(30 * MINUTE))).toBeNull();
    expect(await store.resolve('admin', tokens[1] ?? '', at(30 * MINUTE))).not.toBeNull();
    expect(await db.$count(webSessions)).toBe(11);
  });

  it('revokes one session or every session of a subject', async () => {
    const store = new WebSessionStore(db);
    const a = await store.create('admin', dax, T0);
    const b = await store.create('admin', dax, T0);
    const other = await store.create('admin', { kind: 'discord', id: '200000000000000005' }, T0);
    await store.revoke(a);
    expect(await store.resolve('admin', a, T0)).toBeNull();
    expect(await store.revokeSubject('admin', 'discord', dax.id)).toBe(1);
    expect(await store.resolve('admin', b, T0)).toBeNull();
    expect(await store.resolve('admin', other, T0)).not.toBeNull();
  });

  it('revokePortalMember ends the portal and the panel sessions of the person, nobody else', async () => {
    const store = new WebSessionStore(db);
    const ana = await portalPerson(db, 'ana');
    const bo = await portalPerson(db, 'bo');
    const now = new Date('2026-12-01T10:00:00Z');
    await store.create('portal', { kind: 'portal_member', id: ana.id }, now);
    await store.create('portal', { kind: 'portal_member', id: ana.id }, now);
    const panel = await store.create('admin', { kind: 'portal_member', id: ana.id }, now);
    const other = await store.create('admin', { kind: 'portal_member', id: bo.id }, now);
    const discord = await store.create('admin', { kind: 'discord', id: '200000000000000002' }, now);
    expect(await store.revokePortalMember(ana.id)).toBe(2);
    expect(await store.listSubject('portal', 'portal_member', ana.id)).toEqual([]);
    expect(await store.resolve('admin', panel, now)).toBeNull();
    expect(await store.resolve('admin', other, now)).not.toBeNull();
    expect(await store.resolve('admin', discord, now)).not.toBeNull();
  });

  it('ends the portal and the panel sessions of the person in one statement', async () => {
    const store = new WebSessionStore(db);
    const ana = await portalPerson(db, 'ana');
    await store.create('portal', { kind: 'portal_member', id: ana.id }, T0);
    await store.create('admin', { kind: 'portal_member', id: ana.id }, T0);
    // The store deletes with this.db; create deletes with its transaction, so only the revoke counts here.
    const deletes = vi.spyOn(db, 'delete');
    try {
      expect(await store.revokePortalMember(ana.id)).toBe(1);
      expect(deletes).toHaveBeenCalledTimes(1);
    } finally {
      deletes.mockRestore();
    }
    expect(await db.$count(webSessions)).toBe(0);
  });

  it('keeps the session of keepToken: the other devices and every panel session end', async () => {
    const store = new WebSessionStore(db);
    const ana = await portalPerson(db, 'ana');
    const bo = await portalPerson(db, 'bo');
    const here = await store.create('portal', { kind: 'portal_member', id: ana.id }, T0);
    await store.create('portal', { kind: 'portal_member', id: ana.id }, T0);
    const panel = await store.create('admin', { kind: 'portal_member', id: ana.id }, T0);
    const other = await store.create('portal', { kind: 'portal_member', id: bo.id }, T0);
    const discord = await store.create('admin', { kind: 'discord', id: STAFF }, T0);
    expect(await store.revokePortalMember(ana.id, here)).toBe(1);
    expect(await store.resolve('portal', here, T0)).not.toBeNull();
    expect(await store.listSubject('portal', 'portal_member', ana.id)).toHaveLength(1);
    expect(await store.resolve('admin', panel, T0)).toBeNull();
    expect(await store.resolve('portal', other, T0)).not.toBeNull();
    expect(await store.resolve('admin', discord, T0)).not.toBeNull();
  });

  it('purges idle and too old sessions with the daily job', async () => {
    const store = new WebSessionStore(db);
    const idle = await store.create('admin', dax, T0);
    const live = await store.create('admin', dax, at(5 * DAY));
    const scheduler = new Scheduler(db, pino({ level: 'silent' }));
    registerSessionPurge(scheduler, store, pino({ level: 'silent' }));
    await scheduler.ensureRecurring(at(8 * DAY));
    expect(await scheduler.tick(at(8 * DAY))).toBe(1);
    expect(await store.resolve('admin', idle, at(8 * DAY))).toBeNull();
    expect(await store.resolve('admin', live, at(8 * DAY))).not.toBeNull();
    expect(await db.$count(webSessions)).toBe(1);
    expect(PURGE_SESSIONS_JOB).toBe('web.purge_sessions');
  });

  it('keeps a portal session 90 days from its last use, with no maximum', async () => {
    const store = new WebSessionStore(db);
    const t0 = new Date('2026-01-01T00:00:00Z');
    const token = await store.create('portal', { kind: 'portal_member', id: PERSON }, t0, 'Chrome · Android');
    let session = await store.resolve('portal', token, new Date(t0.getTime() + 89 * DAY));
    expect(session?.device).toBe('Chrome · Android');
    // Used every 60 days, it lives past the 30 days of the panel and past 90.
    let when = t0;
    for (let i = 0; i < 4; i++) {
      when = new Date(when.getTime() + 60 * DAY);
      session = await store.resolve('portal', token, when);
      expect(session).not.toBeNull();
      await store.touch(token, session!, when);
    }
    // 90 days from the last use: alive on day 89, gone on day 91.
    expect(await store.resolve('portal', token, new Date(when.getTime() + 89 * DAY))).not.toBeNull();
    expect(await store.resolve('portal', token, new Date(when.getTime() + 91 * DAY))).toBeNull();
  });

  it('purges an admin session older than 30 days, never a portal session in use', async () => {
    const store = new WebSessionStore(db);
    const t0 = new Date('2026-01-01T00:00:00Z');
    await store.create('admin', { kind: 'discord', id: STAFF }, t0);
    const portal = await store.create('portal', { kind: 'portal_member', id: PERSON }, t0);
    const s = await store.resolve('portal', portal, new Date(t0.getTime() + 80 * DAY));
    await store.touch(portal, s!, new Date(t0.getTime() + 80 * DAY));
    expect(await store.purgeExpired(new Date(t0.getTime() + 100 * DAY))).toBe(1);
    expect(await store.resolve('portal', portal, new Date(t0.getTime() + 100 * DAY))).not.toBeNull();
  });

  it('lists the sessions of a subject, the most recently used first, and signs out all of them but one', async () => {
    const store = new WebSessionStore(db);
    const a = await store.create('portal', { kind: 'portal_member', id: PERSON }, T0, 'Chrome · Android');
    await store.create('portal', { kind: 'portal_member', id: PERSON }, at(MINUTE), 'Safari · iOS');
    await store.create('admin', { kind: 'discord', id: STAFF }, T0);
    const listed = await store.listSubject('portal', 'portal_member', PERSON);
    expect(listed.map((s) => s.device)).toEqual(['Safari · iOS', 'Chrome · Android']);
    expect(await store.revokeOthers('portal', 'portal_member', PERSON, a)).toBe(1);
    expect((await store.listSubject('portal', 'portal_member', PERSON)).map((s) => s.device)).toEqual([
      'Chrome · Android',
    ]);
    // Another area and another subject: the session of the panel stays.
    expect(await store.listSubject('admin', 'discord', STAFF)).toHaveLength(1);
  });
});
