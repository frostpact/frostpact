import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { webSessions } from '../../../src/core/db/schema.ts';
import { ADMIN_SESSION_COOKIE } from '../../../src/core/web/cookies.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, NOW, ORIGIN, PERSONAS, setCookie } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const at = (ms: number) => new Date(NOW.getTime() + ms);
const signedOut = { error: { code: 'signed_out', message: 'Your session has ended. Sign in again.' } };

describe('admin session', () => {
  it('answers 401 signed_out on every /api/admin route without a cookie', async () => {
    const e = await adminEnv(db);
    // A change passes the CSRF guard first: with the panel's headers it reaches the session check.
    const headers = (method: string) =>
      method === 'GET' ? {} : { 'X-Admin': '1', Origin: ORIGIN, 'Content-Type': 'application/json' };
    // A route with a validator is listed once per handler: one entry per method and path.
    const listed = e.app.routes.filter((r) => r.path.startsWith('/api/admin/') && r.method !== 'ALL');
    const routes = [...new Map(listed.map((r) => [`${r.method} ${r.path}`, r])).values()];
    expect(routes.map((r) => `${r.method} ${r.path}`)).toEqual(
      expect.arrayContaining([
        'GET /api/admin/me',
        'GET /api/admin/alliances',
        'GET /api/admin/stream',
        'GET /api/admin/members',
        'GET /api/admin/members/:id',
        'POST /api/admin/members/:id/rank',
        'POST /api/admin/members/:id/transfer',
        'POST /api/admin/members/:id/remove',
        'PUT /api/admin/members/:id/diplomat',
        'GET /api/admin/discord-users',
        'POST /api/admin/members/add',
        'POST /api/admin/members/add/:sessionId/details',
        'POST /api/admin/members/add/:sessionId/confirm',
        'POST /api/admin/members/add/:sessionId/cancel',
        'GET /api/admin/requests',
        'POST /api/admin/requests/:id/approve',
        'POST /api/admin/requests/:id/reject',
        'GET /api/admin/events',
        'GET /api/admin/event-presets',
        'GET /api/admin/events/:id',
        'GET /api/admin/events/:id/occurrences',
        'POST /api/admin/events',
        'PUT /api/admin/events/:id',
        'POST /api/admin/events/:id/pause',
        'POST /api/admin/events/:id/resume',
        'POST /api/admin/events/:id/skip-next',
        'POST /api/admin/events/:id/occurrences/:occurrenceId/cancel',
        'DELETE /api/admin/events/:id',
        'GET /api/admin/occurrences/:occurrenceId',
        'PUT /api/admin/occurrences/:occurrenceId/attendance/:memberId',
        'POST /api/admin/occurrences/:occurrenceId/attendance/from-answers',
        'GET /api/admin/attendance',
        'GET /api/admin/activity',
        'GET /api/admin/giftcodes',
        'GET /api/admin/giftcodes/:code',
        'POST /api/admin/giftcodes',
        'POST /api/admin/giftcodes/queue/pause',
        'POST /api/admin/giftcodes/queue/resume',
        'GET /api/admin/donations',
        'GET /api/admin/donations/settings',
        'PUT /api/admin/donations/settings',
        'POST /api/admin/alliances',
        'POST /api/admin/alliances/:id/archive',
        'GET /api/admin/settings',
        'GET /api/admin/exports/members.csv',
        'GET /api/admin/exports/attendance.csv',
      ]),
    );
    for (const r of routes) {
      const res = await e.app.request(r.path, { method: r.method, headers: headers(r.method) });
      expect(res.status, r.path).toBe(401);
      expect(await res.json()).toEqual(signedOut);
    }
  });

  it('lets a staff session in and refuses an unknown token, clearing the cookie', async () => {
    const e = await adminEnv(db);
    expect((await e.get('/api/admin/me', await e.signIn('dax'))).status).toBe(200);
    const res = await e.get('/api/admin/me', `${ADMIN_SESSION_COOKIE}=forged-token`);
    expect(res.status).toBe(401);
    expect(setCookie(res, ADMIN_SESSION_COOKIE)).toMatch(/Max-Age=0/);
  });

  it('ends the session of a user who left the server', async () => {
    const e = await adminEnv(db);
    const cookie = await e.signIn('dax');
    e.gw.members.delete(PERSONAS.dax.id);
    expect((await e.get('/api/admin/me', cookie)).status).toBe(401);
    expect(await db.$count(webSessions)).toBe(0);
  });

  it('ends the session of an R4 whose role was taken away on Discord', async () => {
    const e = await adminEnv(db);
    const cookie = await e.signIn('dax');
    e.gw.members.get(PERSONAS.dax.id)?.roleIds.delete(await e.role('r4', e.elm.id));
    expect((await e.get('/api/admin/me', cookie)).status).toBe(401);
    expect(await db.$count(webSessions)).toBe(0);
  });

  it('slides the session and its cookie after 5 minutes', async () => {
    const e = await adminEnv(db);
    const cookie = await e.signIn('dax');
    e.clock.now = at(4 * MINUTE);
    expect(setCookie(await e.get('/api/admin/me', cookie), ADMIN_SESSION_COOKIE)).toBeNull();
    e.clock.now = at(6 * MINUTE);
    const renewed = setCookie(await e.get('/api/admin/me', cookie), ADMIN_SESSION_COOKIE);
    expect(renewed).toContain(`Max-Age=${7 * 24 * 3600}`);
    expect(renewed).toMatch(/HttpOnly/);
    expect(renewed).toMatch(/Secure/);
    expect(renewed).toMatch(/SameSite=Lax/);
    expect(renewed).toMatch(/Path=\//);
    const [row] = await db.select().from(webSessions);
    expect(row?.expiresAt).toEqual(at(6 * MINUTE + 7 * DAY));
  });

  it('ends a session 30 days after it was created, even if used every day', async () => {
    const e = await adminEnv(db);
    const cookie = await e.signIn('dax');
    for (let day = 1; day < 30; day++) {
      e.clock.now = at(day * DAY);
      expect((await e.get('/api/admin/me', cookie)).status, `day ${day}`).toBe(200);
    }
    e.clock.now = at(30 * DAY);
    expect((await e.get('/api/admin/me', cookie)).status).toBe(401);
  });

  it('keeps the 10 newest sessions of a staff member', async () => {
    const e = await adminEnv(db);
    const first = await e.signIn('dax', at(0));
    for (let i = 1; i <= 10; i++) await e.signIn('dax', at(i * MINUTE));
    expect((await e.get('/api/admin/me', first)).status).toBe(401);
    expect(await db.$count(webSessions)).toBe(10);
  });

  it('answers 503 starting while the Discord gateway is not ready', async () => {
    const e = await adminEnv(db, { ready: () => false });
    const res = await e.get('/api/admin/me', await e.signIn('dax'));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: { code: 'starting', message: 'The bot is starting. Try again in a minute.' },
    });
  });
});
