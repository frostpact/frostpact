import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { loginLinks, webSessions } from '../../../src/core/db/schema.ts';
import { PORTAL_OAUTH_COOKIE, PORTAL_SESSION_COOKIE } from '../../../src/core/web/cookies.ts';
import { platformKey } from '../../../src/core/web/platformToken.ts';
import { PlatformLogin } from '../../../src/modules/portal/auth/platformLogin.ts';
import { PORTAL_DISCORD_AREA } from '../../../src/modules/portal/routes/auth.ts';
import type { StaffHandoff } from '../../../src/modules/portal/api/types.ts';
import { portalStrings } from '../../../src/modules/portal/strings.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { signPlatformToken, testPlatformKeys } from '../../helpers/platformTokens.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { captureLogger } from '../helpers/logs.ts';
import { NOW, ORIGIN, PERSONAS, setCookie } from '../helpers/adminEnv.ts';
import { PORTAL_ORIGIN, portalEnv } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const ANA = '300000000000000001';
const STRANGER = '300000000000000099';
const keys = testPlatformKeys();
const nowS = Math.floor(NOW.getTime() / 1000);

/** A build of web/ with only the entry page of the portal. */
function build(): string {
  const root = mkdtempSync(join(tmpdir(), 'web-build-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, 'portal.html'),
    '<!doctype html>\n<html>\n  <head>\n    <title>Frostpact Portal</title>\n  </head>\n  <body></body>\n</html>',
  );
  return root;
}

const PLATFORM = { publicKeys: [platformKey(keys.publicKey)], url: 'https://platform.example.org' };

function token(sub: string, claims: Record<string, unknown> = {}, key = keys.privateKey): string {
  return signPlatformToken(key, {
    aud: PORTAL_ORIGIN,
    sub,
    iat: nowS,
    exp: nowS + 60,
    jti: 'abcdefghijklmnop0123',
    ...claims,
  });
}

async function platformPortal() {
  const { logger, lines } = captureLogger();
  const e = await portalEnv(db, {
    logger,
    platform: PLATFORM,
    loginMethods: [
      new PlatformLogin({
        platform: PLATFORM,
        audience: PORTAL_ORIGIN,
        secret: 'client-secret',
        errorUrl: PORTAL_DISCORD_AREA.errorUrl,
        now: () => NOW,
        logger,
      }),
    ],
  });
  /** A browser starts the sign-in: the nonce the platform gets and the cookie that holds it in this browser. */
  const start = async (returnTo = '/portal/events') => {
    const res = await e.portal.request(`/auth/platform/login?returnTo=${encodeURIComponent(returnTo)}`);
    const location = res.headers.get('Location') ?? '';
    const cookie = setCookie(res, PORTAL_OAUTH_COOKIE);
    return {
      res,
      location,
      nonce: new URL(location, 'https://x.example.org').searchParams.get('nonce') ?? '',
      cookie: cookie === null ? null : (cookie.split(';')[0] ?? null),
    };
  };
  /** The platform sends a browser back with a code; `cookie` is the Cookie header of that browser. */
  const callback = (code: string, cookie: string | null, returnTo = '/portal/events') =>
    e.portal.request(
      `/auth/platform/callback?code=${encodeURIComponent(code)}&returnTo=${encodeURIComponent(returnTo)}`,
      { headers: cookie === null ? {} : { cookie } },
    );
  /** The whole sign-in of one browser: start, a code of the platform with its nonce, the callback. */
  const signIn = async (sub: string, claims: Record<string, unknown> = {}, returnTo = '/portal/events') => {
    const begun = await start(returnTo);
    return callback(token(sub, { nonce: begun.nonce, ...claims }), begun.cookie, returnTo);
  };
  return { e, lines, start, callback, signIn };
}

describe('GET /auth/platform/login', () => {
  it('sets a nonce cookie for 10 minutes and sends the browser to the platform with the nonce', async () => {
    const { start } = await platformPortal();
    const { res, location, nonce } = await start('/portal/profile?tab=1');
    expect(res.status).toBe(302);
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(location).toBe(
      `https://platform.example.org/auth/sign-in?to=${encodeURIComponent(PORTAL_ORIGIN)}` +
        `&returnTo=${encodeURIComponent('/portal/profile?tab=1')}&nonce=${nonce}`,
    );
    const cookie = setCookie(res, PORTAL_OAUTH_COOKIE) ?? '';
    expect(cookie).toMatch(/Max-Age=600/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toContain(nonce);
    // Every start has its own nonce.
    expect((await start()).nonce).not.toBe(nonce);
  });

  it('sends an unsafe returnTo to the platform as /portal/', async () => {
    const { start } = await platformPortal();
    const { location } = await start('https://evil.example.org/');
    expect(location).toContain(`&returnTo=${encodeURIComponent('/portal/')}&nonce=`);
  });
});

describe('GET /auth/platform/callback', () => {
  it('signs in a browser: login, the platform, the callback, then the session', async () => {
    const { e, start, callback } = await platformPortal();
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const begun = await start('/portal/events');
    const res = await callback(token(ANA, { nonce: begun.nonce }), begun.cookie);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/portal/events');
    expect(setCookie(res, PORTAL_SESSION_COOKIE)).not.toBeNull();
    // The nonce is spent: its cookie goes.
    expect(setCookie(res, PORTAL_OAUTH_COOKIE)).toMatch(/Max-Age=0/);
    const rows = await db.select().from(webSessions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      area: 'portal',
      subjectKind: 'portal_member',
      subjectId: testIdentity(ANA),
    });
  });

  it("refuses a good code opened by another browser and leaves that browser's session alone", async () => {
    // The attacker signs in at the platform from his own browser and gets a code with his nonce; then a page of his
    // makes the victim's browser open the callback with that code, within the minute.
    const { e, lines, start, callback } = await platformPortal();
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const victim = await e.identities.forDiscord(PERSONAS.root.id);
    const victimSession = await e.portalCookie(victim);
    const attacker = await start();
    const victimStart = await start();
    const code = (jti: string) => token(ANA, { nonce: attacker.nonce, jti });
    for (const [name, cookie] of [
      ['no nonce cookie', victimSession],
      ["the victim's own nonce cookie", `${victimSession}; ${victimStart.cookie}`],
    ] as const) {
      const res = await callback(code(`jti-${name.length}-0123456789`), cookie);
      expect(res.status, name).toBe(302);
      expect(res.headers.get('Location'), name).toBe('/portal/signin?error=expired');
      expect(res.headers.getSetCookie(), name).toEqual([]);
    }
    expect(lines.filter((l) => l.includes('"reason":"nonce"'))).toHaveLength(2);
    // Only the victim's own session, still alive.
    const rows = await db.select().from(webSessions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ subjectId: victim });
    expect((await e.portalGet('/api/portal/me', victimSession)).status).toBe(200);
    const log = lines.join('');
    expect(log).not.toContain(attacker.nonce);
    expect(log).not.toContain(victimStart.nonce);
  });

  it('refuses a code without a nonce, with another nonce, or with a forged or old nonce cookie', async () => {
    const { e, lines, start, callback } = await platformPortal();
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const begun = await start();
    const other = await start();
    const [name, value] = (begun.cookie ?? '').split('=') as [string, string];
    const cases: [string, string, string | null][] = [
      ['no nonce claim', token(ANA, { jti: 'jti-none-0123456789' }), begun.cookie],
      ['another nonce', token(ANA, { nonce: other.nonce, jti: 'jti-other-012345678' }), begun.cookie],
      [
        'a forged cookie',
        token(ANA, { nonce: begun.nonce, jti: 'jti-forged-01234567' }),
        `${name}=${value.slice(0, -2)}xx`,
      ],
    ];
    for (const [label, code, cookie] of cases) {
      const res = await callback(code, cookie);
      expect(res.headers.get('Location'), label).toBe('/portal/signin?error=expired');
      expect(setCookie(res, PORTAL_SESSION_COOKIE), label).toBeNull();
    }
    expect(lines.filter((l) => l.includes('"reason":"nonce"'))).toHaveLength(3);
    expect(await db.select().from(webSessions)).toHaveLength(0);
  });

  it('refuses the nonce cookie of a sign-in started more than 10 minutes ago', async () => {
    const { lines, callback } = await platformPortal();
    const old = new PlatformLogin({
      platform: PLATFORM,
      audience: PORTAL_ORIGIN,
      secret: 'client-secret',
      errorUrl: PORTAL_DISCORD_AREA.errorUrl,
      now: () => new Date(NOW.getTime() - 10 * 60_000),
      logger: captureLogger().logger,
    });
    const app = new Hono();
    old.mount(app as never, async (c) => c.body(null, 204));
    const res = await app.request('/auth/platform/login?returnTo=/portal/');
    const nonce = new URL(res.headers.get('Location') ?? '').searchParams.get('nonce') ?? '';
    const cookie = (setCookie(res, PORTAL_OAUTH_COOKIE) ?? '').split(';')[0] ?? '';
    const late = await callback(token(ANA, { nonce }), cookie);
    expect(late.headers.get('Location')).toBe('/portal/signin?error=expired');
    expect(lines.some((l) => l.includes('"reason":"nonce"'))).toBe(true);
  });

  it('refuses the same code a second time, without a cookie', async () => {
    const { e, lines, start, callback } = await platformPortal();
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const begun = await start();
    const code = token(ANA, { nonce: begun.nonce });
    expect((await callback(code, begun.cookie)).status).toBe(302);
    const again = await callback(code, begun.cookie);
    expect(again.headers.get('Location')).toBe('/portal/signin?error=expired');
    expect(setCookie(again, PORTAL_SESSION_COOKIE)).toBeNull();
    expect(await db.select().from(webSessions)).toHaveLength(1);
    expect(
      lines.filter((l) => l.includes('portal platform sign-in refused') && l.includes('"reason":"reused"')),
    ).toHaveLength(1);
  });

  it('refuses a code for the panel, an expired one, one of another key and an empty one', async () => {
    const { e, lines, start, callback } = await platformPortal();
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const { nonce, cookie } = await start();
    const other = testPlatformKeys();
    const bad = [
      token(ANA, { aud: ORIGIN, nonce, jti: 'jti-aud-0123456789' }),
      token(ANA, { iat: nowS - 120, exp: nowS - 60, nonce, jti: 'jti-exp-0123456789' }),
      token(ANA, { nonce, jti: 'jti-key-0123456789' }, other.privateKey),
      '',
    ];
    for (const code of bad) {
      const res = await callback(code, cookie);
      expect(res.headers.get('Location')).toBe('/portal/signin?error=expired');
      expect(setCookie(res, PORTAL_SESSION_COOKIE)).toBeNull();
    }
    expect(await db.select().from(webSessions)).toHaveLength(0);
    const log = lines.join('');
    expect(log).toContain('"reason":"audience"');
    expect(log).toContain('"reason":"expired"');
    expect(log).toContain('"reason":"signature"');
    expect(log).toContain('"reason":"malformed"');
    expect(log).not.toContain('jti-');
    expect(log).not.toContain('eyJ');
    expect(log).not.toContain(nonce);
  });

  describe.each([
    [4096, 'signature'],
    [4097, 'malformed'],
  ] as const)('a code of %i characters', (length, reason) => {
    it(`is refused as ${reason}: over 4096 before verifying, exactly 4096 verified`, async () => {
      const { e, lines, start, callback } = await platformPortal();
      await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
      const { nonce, cookie } = await start();
      const good = token(ANA, { nonce });
      const res = await callback(`${good}${'a'.repeat(length - good.length)}`, cookie);
      expect(res.headers.get('Location')).toBe('/portal/signin?error=expired');
      expect(setCookie(res, PORTAL_SESSION_COOKIE)).toBeNull();
      expect(
        lines.filter(
          (l) => l.includes('portal platform sign-in refused') && l.includes(`"reason":"${reason}"`),
        ),
      ).toHaveLength(1);
    });
  });

  it('sends a user who is not in the server to not_in_server', async () => {
    const { signIn } = await platformPortal();
    const res = await signIn(STRANGER);
    expect(res.headers.get('Location')).toBe('/portal/signin?error=not_in_server');
    expect(setCookie(res, PORTAL_SESSION_COOKIE)).toBeNull();
  });

  it('falls back to /portal/ without returnTo and ignores an unsafe one', async () => {
    const { e, start, signIn } = await platformPortal();
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const begun = await start();
    const res = await e.portal.request(`/auth/platform/callback?code=${token(ANA, { nonce: begun.nonce })}`, {
      headers: { cookie: begun.cookie ?? '' },
    });
    expect(res.headers.get('Location')).toBe('/portal/');
    const evil = await signIn(ANA, { jti: 'jti-evil-0123456789' }, 'https://evil.example.org/');
    expect(evil.headers.get('Location')).toBe('/portal/');
  });
});

describe('the pages of the portal in platform mode', () => {
  it('send Sign in to the start of the sign-in of the portal itself, and Sign out to the platform', async () => {
    const e = await portalEnv(db, { webRoot: build(), platform: PLATFORM });
    const html = await (await e.portalGet('/portal/signin')).text();
    expect(html).toContain('<meta name="sign-in" content="/auth/platform/login" />');
    expect(html).toContain('<meta name="sign-out" content="https://platform.example.org/auth/sign-out" />');
  });

  it('carry no sign-in meta without a platform', async () => {
    const e = await portalEnv(db, { webRoot: build() });
    const html = await (await e.portalGet('/portal/signin')).text();
    expect(html).not.toContain('name="sign-in"');
    expect(html).not.toContain('name="sign-out"');
  });
});

describe('the hand-off to the panel in platform mode', () => {
  it('goes straight to the panel address, without a login link', async () => {
    const { e } = await platformPortal();
    const root = await e.identities.forDiscord(PERSONAS.root.id);
    const res = await e.portalSend('POST', '/api/portal/staff/handoff', {}, await e.portalCookie(root));
    expect(res.status).toBe(200);
    const body = (await res.json()) as StaffHandoff;
    expect(body.url).toBe(`${ORIGIN}/admin/overview`);
    expect(new Date(body.expiresAt).getTime() - e.clock.now.getTime()).toBe(60_000);
    expect(await db.select().from(loginLinks)).toHaveLength(0);
    const requests = await e.portalSend(
      'POST',
      '/api/portal/staff/handoff',
      { to: 'requests' },
      await e.portalCookie(root),
    );
    expect(((await requests.json()) as StaffHandoff).url).toBe(`${ORIGIN}/admin/requests`);
  });

  it('refuses a member of the staff without Discord with 403 and says why', async () => {
    const { e } = await platformPortal();
    const irina = (await portalPerson(db, 'irina')).id;
    await e.members.submitRequest(irina, e.elm.id, lookedUp('411111160', { nickname: 'Irina' }), NOW);
    await e.members.approve(irina, 'R4', testIdentity(PERSONAS.vik.id), NOW);
    const res = await e.portalSend('POST', '/api/portal/staff/handoff', {}, await e.portalCookie(irina));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: { code: 'forbidden', message: portalStrings.panelNeedsDiscord },
    });
    expect(portalStrings.panelNeedsDiscord).toBe(
      "The staff panel of this server opens through its hosting platform, which signs people in with Discord: without a Discord account you can't open it.",
    );
    expect(await db.select().from(loginLinks)).toHaveLength(0);
  });

  it('keeps the personal links working', async () => {
    const { e } = await platformPortal();
    const row = await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const { code } = await e.portalDeps.links.create(row.identityId, null, e.clock.now);
    const res = await e.portalSend('POST', '/api/portal/link', { code });
    expect(res.status).toBe(200);
    expect(setCookie(res, PORTAL_SESSION_COOKIE)).not.toBeNull();
  });
});
