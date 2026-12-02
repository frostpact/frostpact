import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { webSessions } from '../../../src/core/db/schema.ts';
import { ADMIN_OAUTH_COOKIE, ADMIN_SESSION_COOKIE } from '../../../src/core/web/cookies.ts';
import { DiscordLogin } from '../../../src/modules/admin/auth/discordLogin.ts';
import type { LoginMethod } from '../../../src/modules/admin/auth/loginMethod.ts';
import { FakeDiscordOAuth } from '../../fakes/fakeDiscordOAuth.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { captureLogger } from '../helpers/logs.ts';
import { adminEnv, NOW, ORIGIN, PERSONAS, setCookie } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/** adminEnv with DiscordLogin on a fake Discord and a logger whose lines the test reads. */
async function withDiscord(opts: { clientId?: () => string; loginMethods?: LoginMethod[] } = {}) {
  const { logger, lines } = captureLogger();
  const discord = new FakeDiscordOAuth();
  const login = new DiscordLogin({
    clientId: opts.clientId ?? (() => '100000000000000000'),
    clientSecret: 'client-secret',
    publicUrl: ORIGIN,
    logger,
    fetch: discord.fetch,
    now: () => NOW,
  });
  const e = await adminEnv(db, { logger, loginMethods: [login, ...(opts.loginMethods ?? [])] });
  const sent: { state: string; oauth: string }[] = [];
  /** The login and the callback for the user the code signs in; returns the answer of the callback. */
  const signInWithDiscord = async (userId: string, returnTo = '/admin/overview') => {
    discord.codes.set(`code-${userId}`, userId);
    const start = await e.app.request(`/auth/discord/login?returnTo=${encodeURIComponent(returnTo)}`, {
      headers: { 'CF-Connecting-IP': '203.0.113.7' },
    });
    const state = new URL(start.headers.get('Location') ?? '').searchParams.get('state') ?? '';
    const oauth = (setCookie(start, ADMIN_OAUTH_COOKIE) ?? '').split(';')[0] ?? '';
    sent.push({ state, oauth });
    return e.app.request(`/auth/discord/callback?code=code-${userId}&state=${state}`, {
      headers: { cookie: oauth, 'CF-Connecting-IP': '203.0.113.7' },
    });
  };
  /** The log lines as objects. */
  const logged = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  /** Everything a failed sign-in must never write: the code, the state, the cookies, the token and the secret. */
  const secrets = (userId: string) => {
    const [{ state, oauth } = { state: 'missing', oauth: 'missing' }] = sent.slice(-1);
    return [
      `code-${userId}`,
      `token-for-${userId}`,
      state,
      oauth.split('=')[1] ?? 'missing',
      'client-secret',
      Buffer.from('100000000000000000:client-secret').toString('base64'),
    ];
  };
  return { ...e, discord, lines, logged, secrets, sent, signInWithDiscord };
}

describe('sign-in with Discord', () => {
  it('creates the session of a staff member and goes back to the deep link', async () => {
    const e = await withDiscord();
    const res = await e.signInWithDiscord(PERSONAS.dax.id, '/admin/settings');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/admin/settings');
    const cookie = setCookie(res, ADMIN_SESSION_COOKIE) ?? '';
    expect(cookie).toMatch(
      /^__Host-admin=[A-Za-z0-9_-]{43}; Max-Age=604800; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
    const me = await e.get('/api/admin/me', cookie.split(';')[0] ?? '');
    expect(me.status).toBe(200);
    const [row] = await db.select().from(webSessions);
    expect(row).toMatchObject({ area: 'admin', subjectKind: 'discord', subjectId: PERSONAS.dax.id });
    const signIn = e.lines.map((l) => JSON.parse(l)).find((l) => l.msg === 'admin sign-in');
    expect(signIn).toMatchObject({ level: 30, userId: PERSONAS.dax.id });
  });

  it('refuses a member without R4, R5 or Admin and a user outside the server', async () => {
    const e = await withDiscord();
    e.gw.addMember('200000000000000009', { roleIds: [await e.role('member', e.elm.id)] });
    expect((await e.signInWithDiscord('200000000000000009')).headers.get('Location')).toBe(
      '/admin/login?error=not_staff',
    );
    expect((await e.signInWithDiscord('200000000000000010')).headers.get('Location')).toBe(
      '/admin/login?error=not_in_server',
    );
    expect(await db.$count(webSessions)).toBe(0);
  });

  it('allows 20 sign-in requests a minute per IP', async () => {
    const e = await withDiscord();
    const ip = { 'CF-Connecting-IP': '198.51.100.1' };
    for (let i = 0; i < 20; i++)
      expect((await e.app.request('/auth/discord/login', { headers: ip })).status).toBe(302);
    expect((await e.app.request('/auth/discord/login', { headers: ip })).status).toBe(429);
    expect(
      (await e.app.request('/auth/discord/login', { headers: { 'CF-Connecting-IP': '198.51.100.2' } }))
        .status,
    ).toBe(302);
  });

  it('never logs the code, the state, the token or the cookies', async () => {
    const e = await withDiscord();
    const res = await e.signInWithDiscord(PERSONAS.dax.id);
    const session = (setCookie(res, ADMIN_SESSION_COOKIE) ?? '').split(';')[0] ?? '';
    await e.get('/api/admin/me', session);
    await e.send('POST', '/auth/logout', session, { everywhere: false });
    const all = e.lines.join('\n');
    expect(all).toContain('"route":"/auth/discord/callback"');
    const [{ state, oauth } = { state: 'missing', oauth: 'missing' }] = e.sent;
    const secrets = [
      `code-${PERSONAS.dax.id}`,
      `token-for-${PERSONAS.dax.id}`,
      session.split('=')[1] ?? 'missing',
      oauth.split('=')[1] ?? 'missing',
      state,
      'client-secret',
      'everywhere',
    ];
    for (const secret of secrets) expect(all, secret).not.toContain(secret);
  });
});

describe('a failed sign-in leaves a trace without secrets', () => {
  it('logs the path and the status of a code exchange Discord refuses (e.g. a wrong client secret)', async () => {
    const e = await withDiscord();
    for (const status of [401, 400]) {
      e.discord.failWith = status;
      const res = await e.signInWithDiscord(PERSONAS.dax.id);
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe('/admin/login?error=expired');
      const line = e.logged().find((l) => l.level === 40 && l.status === status);
      expect(line, `warn for ${status}`).toMatchObject({ path: '/oauth2/token', status });
      const all = e.lines.join('\n');
      for (const secret of e.secrets(PERSONAS.dax.id)) expect(all, secret).not.toContain(secret);
    }
    expect(await db.$count(webSessions)).toBe(0);
  });

  it('logs Discord down: the status of a 5xx, the error of a network failure', async () => {
    const e = await withDiscord();
    e.discord.failWith = 502;
    expect((await e.signInWithDiscord(PERSONAS.dax.id)).headers.get('Location')).toBe(
      '/admin/login?error=discord_unavailable',
    );
    expect(e.logged().find((l) => l.level === 40 && l.status === 502)).toMatchObject({
      path: '/oauth2/token',
    });
    e.discord.failWith = 'network';
    expect((await e.signInWithDiscord(PERSONAS.dax.id)).headers.get('Location')).toBe(
      '/admin/login?error=discord_unavailable',
    );
    const network = e.logged().find((l) => l.level === 40 && l.error !== undefined);
    expect(network).toMatchObject({
      path: '/oauth2/token',
      error: { name: 'TypeError', code: 'ECONNRESET' },
    });
    expect(network?.err).toBeUndefined();
    const all = e.lines.join('\n');
    for (const secret of e.secrets(PERSONAS.dax.id)) expect(all, secret).not.toContain(secret);
  });

  it('refuses an access token that cannot go in a header, without logging it', async () => {
    const e = await withDiscord();
    e.discord.badToken = true;
    const res = await e.signInWithDiscord(PERSONAS.dax.id);
    expect(res.headers.get('Location')).toBe('/admin/login?error=discord_unavailable');
    expect(e.logged().find((l) => l.level === 40)).toMatchObject({ path: '/oauth2/token' });
    expect(e.discord.calls.some((c) => c.path === '/users/@me')).toBe(false);
    const all = e.lines.join('\n');
    expect(all).not.toContain(`token-for-${PERSONAS.dax.id}`);
    for (const secret of e.secrets(PERSONAS.dax.id)) expect(all, secret).not.toContain(secret);
    expect(await db.$count(webSessions)).toBe(0);
  });

  it('logs an unexpected error of the exchange and answers expired', async () => {
    let ready = true;
    const e = await withDiscord({
      clientId: () => {
        if (!ready) throw new Error('the application is not ready');
        return '100000000000000000';
      },
    });
    e.discord.codes.set(`code-${PERSONAS.dax.id}`, PERSONAS.dax.id);
    const start = await e.app.request('/auth/discord/login', {
      headers: { 'CF-Connecting-IP': '203.0.113.7' },
    });
    const state = new URL(start.headers.get('Location') ?? '').searchParams.get('state') ?? '';
    const oauth = (setCookie(start, ADMIN_OAUTH_COOKIE) ?? '').split(';')[0] ?? '';
    ready = false;
    const res = await e.app.request(`/auth/discord/callback?code=code-${PERSONAS.dax.id}&state=${state}`, {
      headers: { cookie: oauth, 'CF-Connecting-IP': '203.0.113.7' },
    });
    expect(res.headers.get('Location')).toBe('/admin/login?error=expired');
    expect(e.logged().find((l) => l.level === 40)).toMatchObject({
      err: { message: 'the application is not ready' },
    });
    const all = e.lines.join('\n');
    for (const secret of [
      `code-${PERSONAS.dax.id}`,
      state,
      oauth.split('=')[1] ?? 'missing',
      'client-secret',
    ])
      expect(all, secret).not.toContain(secret);
  });

  it('logs the reason of a refused staff check', async () => {
    const e = await withDiscord();
    e.gw.addMember('200000000000000009', { roleIds: [await e.role('member', e.elm.id)] });
    await e.signInWithDiscord('200000000000000009');
    await e.signInWithDiscord('200000000000000010');
    expect(
      e
        .logged()
        .filter((l) => l.msg === 'admin sign-in refused')
        .map((l) => [l.level, l.reason]),
    ).toEqual([
      [30, 'not_staff'],
      [30, 'not_in_server'],
    ]);
  });
});

describe('the callback always answers with a redirect', () => {
  it('goes to Sign in with discord_unavailable and logs a ref when the staff check or the session fails', async () => {
    const e = await withDiscord();
    e.gw.failOn = 'getMember';
    const res = await e.signInWithDiscord(PERSONAS.dax.id);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/admin/login?error=discord_unavailable');
    expect(setCookie(res, ADMIN_SESSION_COOKIE)).toBeNull();
    const failed = e.logged().find((l) => l.msg === 'admin sign-in failed');
    expect(failed).toMatchObject({ level: 50, ref: expect.stringMatching(/^[0-9a-f]{6}$/) });
    expect(failed?.err).toBeDefined();
    expect(await db.$count(webSessions)).toBe(0);
    const all = e.lines.join('\n');
    for (const secret of e.secrets(PERSONAS.dax.id)) expect(all, secret).not.toContain(secret);
  });

  it('never sends the browser to an unsafe returnTo once the session exists', async () => {
    // A login method that hands onSubject the raw returnTo: onSubject itself keeps the redirect safe.
    const raw: LoginMethod = {
      id: 'raw',
      mount(app, onSubject) {
        app.get('/auth/raw/login', (c) =>
          onSubject(c, { kind: 'discord', id: PERSONAS.dax.id }, c.req.query('returnTo') ?? ''),
        );
      },
    };
    const e = await withDiscord({ loginMethods: [raw] });
    for (const returnTo of ['/admin/settings\r\nX-Evil: 1', '/admin/%2e%2e/api/admin/me', '//evil.example']) {
      const res = await e.app.request(`/auth/raw/login?returnTo=${encodeURIComponent(returnTo)}`);
      expect(res.status, returnTo).toBe(302);
      expect(res.headers.get('Location'), returnTo).toBe('/admin/overview');
      expect(setCookie(res, ADMIN_SESSION_COOKIE), returnTo).toMatch(/^__Host-admin=/);
    }
    const ok = await e.app.request(`/auth/raw/login?returnTo=${encodeURIComponent('/admin/settings?tab=1')}`);
    expect(ok.headers.get('Location')).toBe('/admin/settings?tab=1');
  });
});

describe('sign out', () => {
  it('ends the current session and clears the cookie', async () => {
    const e = await adminEnv(db);
    const cookie = await e.signIn('dax');
    const other = await e.signIn('dax');
    const res = await e.send('POST', '/auth/logout', cookie);
    expect(res.status).toBe(204);
    expect(setCookie(res, ADMIN_SESSION_COOKIE)).toMatch(/Max-Age=0/);
    expect((await e.get('/api/admin/me', cookie)).status).toBe(401);
    expect((await e.get('/api/admin/me', other)).status).toBe(200);
  });

  it('ends every session of the staff member with everywhere', async () => {
    const e = await adminEnv(db);
    const cookie = await e.signIn('dax');
    await e.signIn('dax');
    await e.signIn('vik');
    expect((await e.send('POST', '/auth/logout', cookie, { everywhere: true })).status).toBe(204);
    expect((await db.select().from(webSessions)).map((r) => r.subjectId)).toEqual([PERSONAS.vik.id]);
  });

  it('answers 204 without a session and refuses a sign-out without the panel headers', async () => {
    const e = await adminEnv(db);
    expect((await e.send('POST', '/auth/logout', null)).status).toBe(204);
    const csrf = await e.app.request('/auth/logout', {
      method: 'POST',
      body: '{}',
      headers: { 'Content-Type': 'application/json', cookie: await e.signIn('dax') },
    });
    expect(csrf.status).toBe(403);
    expect((await e.send('POST', '/auth/logout', null, { everywhere: 'yes' })).status).toBe(400);
  });
});
