import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { loginLinks, webSessions } from '../../../src/core/db/schema.ts';
import { PORTAL_SESSION_COOKIE } from '../../../src/core/web/cookies.ts';
import { platformKey } from '../../../src/core/web/platformToken.ts';
import { PlatformLogin } from '../../../src/modules/portal/auth/platformLogin.ts';
import { PORTAL_DISCORD_AREA } from '../../../src/modules/portal/routes/auth.ts';
import type { StaffHandoff } from '../../../src/modules/portal/api/types.ts';
import { testIdentity } from '../../helpers/people.ts';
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
    platform: { publicKeys: [platformKey(keys.publicKey)], url: 'https://platform.example.org' },
    loginMethods: [
      new PlatformLogin({
        keys: [platformKey(keys.publicKey)],
        audience: PORTAL_ORIGIN,
        errorUrl: PORTAL_DISCORD_AREA.errorUrl,
        now: () => NOW,
        logger,
      }),
    ],
  });
  const callback = (code: string, returnTo = '/portal/events') =>
    e.portal.request(
      `/auth/platform/callback?code=${encodeURIComponent(code)}&returnTo=${encodeURIComponent(returnTo)}`,
    );
  return { e, lines, callback };
}

describe('GET /auth/platform/callback', () => {
  it('opens a portal session for the person of a good code and goes to returnTo', async () => {
    const { e, callback } = await platformPortal();
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const res = await callback(token(ANA));
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/portal/events');
    expect(setCookie(res, PORTAL_SESSION_COOKIE)).not.toBeNull();
    const rows = await db.select().from(webSessions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      area: 'portal',
      subjectKind: 'portal_member',
      subjectId: testIdentity(ANA),
    });
  });

  it('refuses the same code a second time, without a cookie', async () => {
    const { e, callback } = await platformPortal();
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    expect((await callback(token(ANA))).status).toBe(302);
    const again = await callback(token(ANA));
    expect(again.headers.get('Location')).toBe('/portal/signin?error=expired');
    expect(setCookie(again, PORTAL_SESSION_COOKIE)).toBeNull();
    expect(await db.select().from(webSessions)).toHaveLength(1);
  });

  it('refuses a code for the panel, an expired one, one of another key and an oversized one', async () => {
    const { e, lines, callback } = await platformPortal();
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const other = testPlatformKeys();
    const bad = [
      token(ANA, { aud: ORIGIN, jti: 'jti-aud-0123456789' }),
      token(ANA, { iat: nowS - 120, exp: nowS - 60, jti: 'jti-exp-0123456789' }),
      token(ANA, { jti: 'jti-key-0123456789' }, other.privateKey),
      'a'.repeat(4097),
      '',
    ];
    for (const code of bad) {
      const res = await callback(code);
      expect(res.headers.get('Location')).toBe('/portal/signin?error=expired');
      expect(setCookie(res, PORTAL_SESSION_COOKIE)).toBeNull();
    }
    expect(await db.select().from(webSessions)).toHaveLength(0);
    const log = lines.join('');
    expect(log).toContain('"reason":"audience"');
    expect(log).toContain('"reason":"expired"');
    expect(log).toContain('"reason":"signature"');
    expect(log).not.toContain('jti-');
    expect(log).not.toContain('eyJ');
  });

  it('sends a user who is not in the server to not_in_server', async () => {
    const { callback } = await platformPortal();
    const res = await callback(token(STRANGER));
    expect(res.headers.get('Location')).toBe('/portal/signin?error=not_in_server');
    expect(setCookie(res, PORTAL_SESSION_COOKIE)).toBeNull();
  });

  it('falls back to /portal/ without returnTo and ignores an unsafe one', async () => {
    const { e, callback } = await platformPortal();
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const res = await e.portal.request(`/auth/platform/callback?code=${token(ANA)}`);
    expect(res.headers.get('Location')).toBe('/portal/');
    const evil = await callback(token(ANA, { jti: 'jti-evil-0123456789' }), 'https://evil.example.org/');
    expect(evil.headers.get('Location')).toBe('/portal/');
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

  it('keeps the personal links working', async () => {
    const { e } = await platformPortal();
    const row = await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const { code } = await e.portalDeps.links.create(row.identityId, null, e.clock.now);
    const res = await e.portalSend('POST', '/api/portal/link', { code });
    expect(res.status).toBe(200);
    expect(setCookie(res, PORTAL_SESSION_COOKIE)).not.toBeNull();
  });
});
