import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pushSubscriptions, webSessions } from '../../../src/core/db/schema.ts';
import { PORTAL_SESSION_COOKIE } from '../../../src/core/web/cookies.ts';
import { hashToken } from '../../../src/core/web/sessions.ts';
import type { PortalMe } from '../../../src/modules/portal/api/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { browserKeys } from '../../fixtures/webPush.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { PERSONAS, setCookie } from '../helpers/adminEnv.ts';
import { portalEnv } from '../helpers/portalEnv.ts';
import { PortalAuth } from '../../../src/modules/portal/auth/portalAuth.ts';
import { allianceRolesOf } from '../../../src/core/actor.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const ANA = '300000000000000001';
const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36';
const HOUR = 3_600_000;

const FCM = 'https://fcm.googleapis.com/fcm/send/';

const sessionRows = () => db.select().from(webSessions);
/** The row of the session of a Cookie header. */
const sessionOf = (cookie: string) =>
  db
    .select()
    .from(webSessions)
    .where(eq(webSessions.tokenHash, hashToken(cookie.split('=')[1] ?? '')));
const me = async (res: Response) => (await res.json()) as PortalMe;

/** Signs in with the fake method and returns the answer and the Cookie header it set (null when none). */
async function signIn(e: Awaited<ReturnType<typeof portalEnv>>, discord: string, returnTo?: string) {
  const query = `discord=${discord}${returnTo === undefined ? '' : `&returnTo=${encodeURIComponent(returnTo)}`}`;
  const res = await e.portal.request(`/auth/test/login?${query}`, { headers: { 'User-Agent': UA } });
  const set = setCookie(res, PORTAL_SESSION_COOKIE);
  return { res, cookie: set === null ? null : (set.split(';')[0] ?? null), set };
}

describe('sign-in with Discord', () => {
  it('sends to the sign-in page with discord_unavailable when the database fails during the sign-in', async () => {
    const e = await portalEnv(db);
    vi.spyOn(e.identities, 'byDiscord').mockRejectedValue(new Error('db down'));
    const { res, cookie } = await signIn(e, ANA);
    expect(res.headers.get('Location')).toBe('/portal/signin?error=discord_unavailable');
    expect(cookie).toBeNull();
  });

  it('lets an Admin in with the portal closed, with a session of the identity', async () => {
    const e = await portalEnv(db, { open: false });
    const { res, cookie, set } = await signIn(e, PERSONAS.root.id);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/portal/');
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/Secure/);
    const rows = await sessionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      area: 'portal',
      subjectKind: 'portal_member',
      subjectId: testIdentity(PERSONAS.root.id),
      device: 'Chrome · Android',
    });
    const body = await me(await e.portalGet('/api/portal/me', cookie));
    expect(body.staff.isAdmin).toBe(true);
    expect(body.open).toBe(false);
  });

  it('sends a member to the sign-in page with the portal closed, without a session', async () => {
    const e = await portalEnv(db, { open: false });
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const { res, cookie } = await signIn(e, ANA);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/portal/signin?error=portal_closed');
    expect(cookie).toBeNull();
    expect(await sessionRows()).toHaveLength(0);
  });

  it('sends a stranger to the server to the sign-in page, without creating an identity', async () => {
    const e = await portalEnv(db);
    const { res } = await signIn(e, '300000000000000098');
    expect(res.headers.get('Location')).toBe('/portal/signin?error=not_in_server');
    expect(await sessionRows()).toHaveLength(0);
    expect(await e.identities.byDiscord('300000000000000098')).toBeNull();
  });

  it('ends the session of whoever was signed in on the same browser, and its push subscription', async () => {
    const e = await portalEnv(db, {}, { pushes: true });
    const sasha = await portalPerson(db, 'sasha');
    await e.members.addApproved(
      sasha.id,
      e.elm.id,
      lookedUp('411111120', { nickname: 'Sasha' }),
      'R2',
      testIdentity(PERSONAS.vik.id),
      e.clock.now,
    );
    const cookieA = await e.portalCookie(sasha.id);
    const k = browserKeys();
    const sub = await e.portalSend(
      'POST',
      '/api/portal/push/subscriptions',
      { endpoint: `${FCM}shared`, keys: { p256dh: k.p256dh, auth: k.authText }, language: 'en' },
      cookieA,
    );
    expect(sub.status).toBe(204);
    // A refused sign-in on that browser leaves the session of Sasha as it is.
    const refused = await e.portal.request('/auth/test/login?discord=300000000000000098', {
      headers: { 'User-Agent': UA, cookie: cookieA },
    });
    expect(refused.headers.get('Location')).toBe('/portal/signin?error=not_in_server');
    expect(await sessionOf(cookieA)).toHaveLength(1);
    // The same browser (it sends the cookie of Sasha) signs in as Dax with Discord.
    const res = await e.portal.request(`/auth/test/login?discord=${PERSONAS.dax.id}`, {
      headers: { 'User-Agent': UA, cookie: cookieA },
    });
    expect(res.status).toBe(302);
    const cookieB = setCookie(res, PORTAL_SESSION_COOKIE)?.split(';')[0] ?? null;
    expect((await me(await e.portalGet('/api/portal/me', cookieB))).identityId).toBe(
      testIdentity(PERSONAS.dax.id),
    );
    expect(await sessionOf(cookieA)).toHaveLength(0);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(0);
    const counts = await e.portalDeps.push.toPeople(
      [sasha.id],
      'mention',
      () => ({ type: 'mention', title: 'Sasha only', body: 'a channel of Sasha', url: '/portal/chat/1' }),
      { ttlSeconds: 60, urgency: 'high' },
    );
    expect(counts.ok).toBe(0);
    expect(e.pushSender.sent).toEqual([]);
    await e.settle();
  });

  it('goes back to /portal/ when returnTo leaves the portal', async () => {
    const e = await portalEnv(db);
    expect((await signIn(e, PERSONAS.root.id, '//evil.example')).res.headers.get('Location')).toBe(
      '/portal/',
    );
    expect((await signIn(e, PERSONAS.root.id, '/portal/profile')).res.headers.get('Location')).toBe(
      '/portal/profile',
    );
  });
});

describe('the session of the portal', () => {
  it('names a member with Discord by the name of the server, not by the nickname of the game', async () => {
    const e = await portalEnv(db);
    e.gw.addMember(ANA, { displayName: 'Ana on Discord' });
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'AnaInGame' });
    const { cookie } = await signIn(e, ANA);
    expect((await me(await e.portalGet('/api/portal/me', cookie))).name).toBe('Ana on Discord');
  });

  it('gives no retryAt once the 24 hours after a rejection are over', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'fay');
    await e.members.submitRequest(
      p.id,
      e.elm.id,
      lookedUp('411111114'),
      new Date(e.clock.now.getTime() - 26 * HOUR),
    );
    await e.members.reject(p.id, 'Not in our alliance', new Date(e.clock.now.getTime() - 25 * HOUR));
    const body = await me(await e.portalGet('/api/portal/me', await e.portalCookie(p.id)));
    expect(body.member).toMatchObject({ status: 'rejected', retryAt: null });
  });

  it('answers 401 signed_out to a session not used for more than 90 days, and clears the cookie', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'gil');
    const cookie = await e.portalCookie(p.id, new Date(e.clock.now.getTime() - 91 * 24 * HOUR));
    const res = await e.portalGet('/api/portal/me', cookie);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('signed_out');
    expect(setCookie(res, PORTAL_SESSION_COOKIE)).toMatch(/Max-Age=0/);
  });

  it('answers 503 starting on the API until the bot is ready', async () => {
    const e = await portalEnv(db, { ready: () => false });
    const res = await e.portalGet('/api/portal/me');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: { code: 'starting', message: 'The bot is starting. Try again in a minute.' },
    });
  });

  it('refuses a JSON body over 16 KB with 413 too_large', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'hal');
    const res = await e.portalSend(
      'PUT',
      '/api/portal/me/prefs',
      { language: 'en', pad: 'x'.repeat(17 * 1024) },
      await e.portalCookie(p.id),
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: { code: 'too_large', message: 'This request is too large.' } });
  });

  it('refuses a change with the header of the portal and another Origin', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'ida');
    const res = await e.portalSend(
      'PUT',
      '/api/portal/me/prefs',
      { language: 'en' },
      await e.portalCookie(p.id),
      { Origin: 'https://evil.example' },
    );
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('csrf');
  });

  it('keeps a session of a non-Admin with the portal closed and answers 403 portal_closed', async () => {
    const e = await portalEnv(db, { open: false });
    const row = await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const cookie = await e.portalCookie(row.identityId);
    const res = await e.portalGet('/api/portal/me', cookie);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: { code: 'portal_closed', message: "The portal isn't open yet." },
    });
    expect(await sessionRows()).toHaveLength(1);
  });

  it('shows a member with Discord', async () => {
    const e = await portalEnv(db);
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const { cookie } = await signIn(e, ANA);
    const body = await me(await e.portalGet('/api/portal/me', cookie));
    expect(body).toMatchObject({
      identityId: testIdentity(ANA),
      name: 'Ana',
      hasDiscord: true,
      member: { status: 'approved', allianceTag: 'ELM', rank: 'R2', rejectedReason: null, retryAt: null },
      staff: { level: 1, isAdmin: false, allianceId: String(e.elm.id) },
      language: null,
      open: true,
      modules: { giftcodes: true, events: true },
    });
  });

  it('shows an R4 without Discord with the level of the roles the sync would give', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'dana');
    await e.members.addApproved(
      p.id,
      e.elm.id,
      lookedUp('411111112', { nickname: 'Dana' }),
      'R4',
      testIdentity(PERSONAS.vik.id),
      e.clock.now,
    );
    const body = await me(await e.portalGet('/api/portal/me', await e.portalCookie(p.id)));
    expect(body).toMatchObject({
      name: 'Dana',
      hasDiscord: false,
      member: { status: 'approved', rank: 'R4', allianceTag: 'ELM' },
      staff: { level: 4, isAdmin: false, allianceId: String(e.elm.id) },
    });
  });

  it('shows a person without Discord waiting for the review', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'eli');
    await e.members.submitRequest(p.id, e.elm.id, lookedUp('411111113'), e.clock.now);
    const body = await me(await e.portalGet('/api/portal/me', await e.portalCookie(p.id)));
    expect(body.staff).toMatchObject({ level: 0, isAdmin: false });
    expect(body.member).toMatchObject({ status: 'pending', retryAt: null });
    expect(body.name).toBe('Chief113');
  });

  it('gives a rejected person the reason and the time they may ask again', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'fay');
    await e.members.submitRequest(
      p.id,
      e.elm.id,
      lookedUp('411111114'),
      new Date(e.clock.now.getTime() - 3 * HOUR),
    );
    await e.members.reject(p.id, 'Not in our alliance', new Date(e.clock.now.getTime() - 2 * HOUR));
    const body = await me(await e.portalGet('/api/portal/me', await e.portalCookie(p.id)));
    expect(body.name).toBe('Portal member');
    expect(body.member).toMatchObject({
      status: 'rejected',
      rejectedReason: 'Not in our alliance',
      retryAt: new Date(e.clock.now.getTime() + 22 * HOUR).toISOString(),
    });
  });

  it('ends the session of a person with Discord who left the server', async () => {
    const e = await portalEnv(db);
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const cookie = await e.portalCookie(testIdentity(ANA));
    e.gw.members.delete(ANA);
    const res = await e.portalGet('/api/portal/me', cookie);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('signed_out');
    expect(await sessionRows()).toHaveLength(0);
    expect(setCookie(res, PORTAL_SESSION_COOKIE)).toMatch(/Max-Age=0/);
  });

  it('ends the session of an erased identity', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'gus');
    const cookie = await e.portalCookie(p.id);
    await e.identities.markErased(p.id, e.clock.now);
    expect((await e.portalGet('/api/portal/me', cookie)).status).toBe(401);
    expect(await sessionRows()).toHaveLength(0);
  });

  it('renews the cookie for 90 days when the session slides', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'hal');
    const cookie = await e.portalCookie(p.id);
    e.clock.now = new Date(e.clock.now.getTime() + 6 * 60_000);
    const res = await e.portalGet('/api/portal/me', cookie);
    expect(res.status).toBe(200);
    const set = setCookie(res, PORTAL_SESSION_COOKIE) ?? '';
    const maxAge = Number(/Max-Age=(\d+)/.exec(set)?.[1]);
    expect(maxAge).toBe(90 * 86_400);
  });

  it('answers 401 signed_out without a cookie, with no-store and the CSP of the portal', async () => {
    const e = await portalEnv(db);
    const res = await e.portalGet('/api/portal/me');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: 'signed_out', message: 'Your session has ended. Sign in again.' },
    });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Content-Security-Policy')).toContain("worker-src 'self'");
    expect(res.headers.get('Content-Security-Policy')).toContain("img-src 'self' data: blob:");
  });

  it('ends a session of another subject kind', async () => {
    const e = await portalEnv(db);
    const token = await e.sessions.create('portal', { kind: 'discord', id: PERSONAS.root.id }, e.clock.now);
    const res = await e.portalGet('/api/portal/me', `${PORTAL_SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(401);
    expect(await sessionRows()).toHaveLength(0);
  });

  it('does not accept the token of a session of the panel', async () => {
    const e = await portalEnv(db);
    const adminToken = (await e.signIn('root')).split('=')[1] ?? '';
    const res = await e.portalGet('/api/portal/me', `${PORTAL_SESSION_COOKIE}=${adminToken}`);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('signed_out');
    expect(setCookie(res, PORTAL_SESSION_COOKIE)).toMatch(/Max-Age=0/);
    // The area filter answered, not a revoke by subject: the session of the panel is still there.
    expect(await db.select().from(webSessions).where(eq(webSessions.area, 'admin'))).toHaveLength(1);
  });
});

describe('Sign out', () => {
  it('needs the CSRF header, then deletes the session and clears the cookie', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'ida');
    const cookie = await e.portalCookie(p.id);
    const refused = await e.portal.request('/api/portal/logout', {
      method: 'POST',
      body: '{}',
      headers: { 'Content-Type': 'application/json', Origin: 'https://portal.test', cookie },
    });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('csrf');
    expect(await sessionRows()).toHaveLength(1);
    const res = await e.portalSend('POST', '/api/portal/logout', {}, cookie);
    expect(res.status).toBe(204);
    expect(setCookie(res, PORTAL_SESSION_COOKIE)).toMatch(/Max-Age=0/);
    expect(await db.select().from(webSessions).where(eq(webSessions.subjectId, p.id))).toHaveLength(0);
  });

  it('answers 204 without a session', async () => {
    const e = await portalEnv(db);
    expect((await e.portalSend('POST', '/api/portal/logout')).status).toBe(204);
  });
});

describe('the roles of a portal person', () => {
  it('gives the real roles to a person with Discord and the roles the sync would give to one without', async () => {
    const e = await portalEnv(db);
    const auth = new PortalAuth({
      identities: e.identities,
      members: e.members,
      gateway: () => e.gw,
      actors: e.actors,
      allianceRoles: async () => allianceRolesOf(await e.managed.list()),
      open: true,
    });
    const row = await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const withDiscord = await auth.resolve(row.identityId);
    expect(withDiscord.ok && [...withDiscord.who.roleIds].sort()).toEqual(
      [...(e.gw.members.get(ANA)?.roleIds ?? [])].sort(),
    );
    const p = await portalPerson(db, 'dana');
    await e.members.addApproved(
      p.id,
      e.elm.id,
      lookedUp('411111112', { nickname: 'Dana' }),
      'R4',
      testIdentity(PERSONAS.vik.id),
      e.clock.now,
    );
    const without = await auth.resolve(p.id);
    expect(without.ok && [...without.who.roleIds].sort()).toEqual(
      [await e.role('member', e.elm.id), await e.role('r4', e.elm.id)].sort(),
    );
  });
});
