import { Hono, type Context } from 'hono';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { ADMIN_OAUTH_COOKIE } from '../../../src/core/web/cookies.ts';
import type { WebSubject } from '../../../src/core/web/sessions.ts';
import { DiscordLogin, STATE_TTL_MS } from '../../../src/modules/admin/auth/discordLogin.ts';
import { safeReturnTo } from '../../../src/modules/admin/auth/loginMethod.ts';
import type { AdminEnv } from '../../../src/modules/admin/auth/session.ts';
import { FakeDiscordOAuth } from '../../fakes/fakeDiscordOAuth.ts';

const PUBLIC_URL = 'https://admin.example.org';
const DAX = '200000000000000003';

function setup(publicUrl = PUBLIC_URL) {
  const discord = new FakeDiscordOAuth();
  discord.codes.set('good-code', DAX);
  const clock = { now: new Date('2026-11-24T15:00:00Z') };
  const login = new DiscordLogin({
    clientId: () => '100000000000000000',
    clientSecret: 'client-secret',
    publicUrl,
    logger: pino({ level: 'silent' }),
    fetch: discord.fetch,
    now: () => clock.now,
  });
  const signedIn: { subject: WebSubject; returnTo: string }[] = [];
  const app = new Hono<AdminEnv>();
  login.mount(app, async (c: Context, subject, returnTo) => {
    signedIn.push({ subject, returnTo });
    return c.redirect(returnTo, 302);
  });
  /** The start, then the callback with the cookie and the state of the start. */
  const start = async (returnTo?: string) => {
    const res = await app.request(
      `/auth/discord/login${returnTo === undefined ? '' : `?returnTo=${encodeURIComponent(returnTo)}`}`,
    );
    const location = new URL(res.headers.get('Location') ?? '');
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith(`${ADMIN_OAUTH_COOKIE}=`)) ?? '';
    return {
      res,
      location,
      cookie: cookie.split(';')[0] ?? '',
      state: location.searchParams.get('state') ?? '',
    };
  };
  const callback = (query: string, cookie: string) =>
    app.request(`/auth/discord/callback?${query}`, { headers: { cookie } });
  return { discord, clock, app, signedIn, start, callback };
}

describe('DiscordLogin start', () => {
  it('puts the path of the public address in the redirect', async () => {
    const { start } = setup('https://example.org/s/abc');
    const { location } = await start('/admin');
    expect(location.searchParams.get('redirect_uri')).toBe('https://example.org/s/abc/auth/discord/callback');
  });

  it('sends the browser to Discord with identify only, the state and the redirect of the panel', async () => {
    const { start } = setup();
    const { res, location, cookie, state } = await start('/admin/members/123');
    expect(res.status).toBe(302);
    expect(`${location.origin}${location.pathname}`).toBe('https://discord.com/oauth2/authorize');
    expect(Object.fromEntries(location.searchParams)).toEqual({
      response_type: 'code',
      client_id: '100000000000000000',
      scope: 'identify',
      state,
      redirect_uri: `${PUBLIC_URL}/auth/discord/callback`,
      prompt: 'none',
    });
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const attributes = res.headers.getSetCookie()[0] ?? '';
    expect(cookie.startsWith(`${ADMIN_OAUTH_COOKIE}=`)).toBe(true);
    expect(attributes).toMatch(/Max-Age=600/);
    expect(attributes).toMatch(/HttpOnly/);
    expect(attributes).toMatch(/Secure/);
    expect(attributes).toMatch(/SameSite=Lax/);
    expect(attributes).not.toContain(state);
  });

  it.each([
    ['/admin/members/123?tab=attendance', '/admin/members/123?tab=attendance'],
    ['/admin', '/admin'],
    ['/admin?tab=1', '/admin?tab=1'],
    ['/admin/events/1/occurrences/2', '/admin/events/1/occurrences/2'],
    ['/admin/members?q=John%20Doe', '/admin/members?q=John%20Doe'],
    ['/admin/members?q=%2e%2e', '/admin/members?q=%2e%2e'],
    ['https://evil.example/admin', '/admin/overview'],
    ['//evil.example/admin', '/admin/overview'],
    ['/admin/../api/admin/me', '/admin/overview'],
    ['/admin/%2e%2e/api/admin/me', '/admin/overview'],
    ['/admin/%2E%2E/api/admin/me', '/admin/overview'],
    ['/admin/.%2e/api', '/admin/overview'],
    ['/admin/..%2fapi/admin/me', '/admin/overview'],
    ['/admin\\..\\api', '/admin/overview'],
    ['/admin/%5c..%5capi', '/admin/overview'],
    ['/admin/%zz', '/admin/overview'],
    ['/admin/settings\r\nSet-Cookie: x=1', '/admin/overview'],
    ['/admin/settings\nx', '/admin/overview'],
    ['/admin/settings?tab=1\r\nX-Evil: 1', '/admin/overview'],
    ['/admin/members\t1', '/admin/overview'],
    ['/admin/members 1', '/admin/overview'],
    ['/admin/members\u0000', '/admin/overview'],
    ['/admin/members\u007f', '/admin/overview'],
    ['/admin/members\u0085', '/admin/overview'],
    ['/admin/members?q=\u009b', '/admin/overview'],
    ['/admin/members#tab', '/admin/overview'],
    ['/portal/home', '/admin/overview'],
    [`/admin/${'x'.repeat(520)}`, '/admin/overview'],
    [undefined, '/admin/overview'],
  ])('returnTo %j → %s', (input, output) => {
    expect(safeReturnTo(input)).toBe(output);
  });
});

describe('DiscordLogin callback', () => {
  it('signs the Discord user in, revokes the token and clears the state cookie', async () => {
    const { start, callback, signedIn, discord } = setup();
    const { cookie, state } = await start('/admin/members/123');
    const res = await callback(`code=good-code&state=${state}`, cookie);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/admin/members/123');
    expect(signedIn).toEqual([{ subject: { kind: 'discord', id: DAX }, returnTo: '/admin/members/123' }]);
    expect(res.headers.getSetCookie().find((c) => c.startsWith(`${ADMIN_OAUTH_COOKIE}=`))).toMatch(
      /Max-Age=0/,
    );
    const token = discord.calls.find((c) => c.path === '/oauth2/token');
    expect(token?.authorization).toBe(
      `Basic ${Buffer.from('100000000000000000:client-secret').toString('base64')}`,
    );
    expect(new URLSearchParams(token?.body)).toEqual(
      new URLSearchParams({
        grant_type: 'authorization_code',
        code: 'good-code',
        redirect_uri: `${PUBLIC_URL}/auth/discord/callback`,
      }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(discord.revoked()).toEqual([`token-for-${DAX}`]);
  });

  it('answers expired to a state of another tab, a forged cookie, no cookie or a late return', async () => {
    const { start, callback, clock, signedIn } = setup();
    const first = await start();
    const second = await start();
    const expired = '/admin/login?error=expired';
    expect(
      (await callback(`code=good-code&state=${first.state}`, second.cookie)).headers.get('Location'),
    ).toBe(expired);
    const forged = `${first.cookie.slice(0, -3)}abc`;
    expect((await callback(`code=good-code&state=${first.state}`, forged)).headers.get('Location')).toBe(
      expired,
    );
    expect((await callback(`code=good-code&state=${first.state}`, '')).headers.get('Location')).toBe(expired);
    const late = await start();
    clock.now = new Date(clock.now.getTime() + STATE_TTL_MS);
    expect((await callback(`code=good-code&state=${late.state}`, late.cookie)).headers.get('Location')).toBe(
      expired,
    );
    expect((await callback('state=short', late.cookie)).headers.get('Location')).toBe(expired);
    expect(signedIn).toEqual([]);
  });

  it('answers denied when the user cancels on Discord and discord_unavailable on other errors', async () => {
    const { start, callback } = setup();
    const { cookie, state } = await start();
    expect((await callback(`error=access_denied&state=${state}`, cookie)).headers.get('Location')).toBe(
      '/admin/login?error=denied',
    );
    expect((await callback('error=server_error', cookie)).headers.get('Location')).toBe(
      '/admin/login?error=discord_unavailable',
    );
  });

  it('answers discord_unavailable when Discord does not answer or fails, expired for a refused code', async () => {
    const { start, callback, discord } = setup();
    for (const failure of ['network', 502, 429] as const) {
      discord.failWith = failure;
      const { cookie, state } = await start();
      expect((await callback(`code=good-code&state=${state}`, cookie)).headers.get('Location')).toBe(
        '/admin/login?error=discord_unavailable',
      );
    }
    discord.failWith = null;
    const { cookie, state } = await start();
    expect((await callback(`code=used-code&state=${state}`, cookie)).headers.get('Location')).toBe(
      '/admin/login?error=expired',
    );
  });
});
