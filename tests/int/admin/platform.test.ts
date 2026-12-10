import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { webSessions } from '../../../src/core/db/schema.ts';
import { PLATFORM_IDENTITY_HEADER, platformKey } from '../../../src/core/web/platformToken.ts';
import { TestLogin } from '../../e2e/testLogin.ts';
import { signPlatformToken, testPlatformKeys } from '../../helpers/platformTokens.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { captureLogger } from '../helpers/logs.ts';
import type { AdminDeps } from '../../../src/modules/admin/deps.ts';
import { adminEnv, NOW, PERSONAS } from '../helpers/adminEnv.ts';

// The real security module with clientIp counted: no route of the panel may ask for the IP of the client.
const clientIpSpy = vi.hoisted(() => vi.fn());
vi.mock('../../../src/core/web/security.ts', async (original) => {
  const real = await original<typeof import('../../../src/core/web/security.ts')>();
  return {
    ...real,
    clientIp: (c: Parameters<typeof real.clientIp>[0]) => {
      clientIpSpy(c);
      return real.clientIp(c);
    },
  };
});

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const PANEL = 'http://localhost:8181/s/abc';
const ORIGIN = 'http://localhost:8181';
const keys = testPlatformKeys();
const nowS = Math.floor(NOW.getTime() / 1000);

/** A token of the test platform for `sub`; `claims` replace the defaults, `key` signs with another key. */
function token(sub: string, claims: Record<string, unknown> = {}, key = keys.privateKey): string {
  return signPlatformToken(key, {
    aud: PANEL,
    sub,
    iat: nowS,
    exp: nowS + 60,
    jti: 'abcdefghijklmnop0123',
    ...claims,
  });
}

/** The panel in platform mode under /s/abc; the sign-in methods are passed on purpose: they must not be mounted. */
async function platformEnv(over: Partial<AdminDeps> = {}) {
  const { logger, lines } = captureLogger();
  const e = await adminEnv(db, {
    logger,
    publicUrl: PANEL,
    loginMethods: [new TestLogin()],
    ...over,
    platform: { publicKeys: [platformKey(keys.publicKey)], url: 'https://platform.example.org' },
  });
  e.app.post('/api/admin/probe', async (c) => c.json({ ok: true }));
  const request = (
    method: string,
    path: string,
    identity: string | null,
    extra: Record<string, string> = {},
  ) =>
    e.app.request(path, {
      method,
      ...(method === 'GET' ? {} : { body: '{}' }),
      headers: {
        ...(method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-Admin': '1', Origin: ORIGIN }),
        ...(identity === null ? {} : { [PLATFORM_IDENTITY_HEADER]: identity }),
        ...extra,
      },
    });
  return { ...e, lines, request };
}

const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;
const sessionRows = async () => (await db.select().from(webSessions)).length;

describe('the panel in platform mode', () => {
  it('takes the identity of the header, with no cookie and no session of its own', async () => {
    const e = await platformEnv();
    const res = await e.request('GET', '/s/abc/api/admin/me', token(PERSONAS.dax.id));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      subject: { kind: 'discord', id: PERSONAS.dax.id },
      role: 'R4',
      sessionExpiresAt: null,
    });
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await sessionRows()).toBe(0);
  });

  it('answers 401 signed_out, with no cookie, to a missing or a refused identity', async () => {
    const e = await platformEnv();
    const other = testPlatformKeys();
    const cases: [string, string | null, string][] = [
      ['missing', null, ''],
      ['expired', token(PERSONAS.dax.id, { iat: nowS - 120, exp: nowS - 60 }), 'expired'],
      ['other key', token(PERSONAS.dax.id, {}, other.privateKey), 'signature'],
      ['other audience', token(PERSONAS.dax.id, { aud: 'http://localhost:8181/s/xyz' }), 'audience'],
      ['too long', `${token(PERSONAS.dax.id)}${'a'.repeat(5000)}`, 'malformed'],
    ];
    for (const [name, identity, reason] of cases) {
      const res = await e.request('GET', '/s/abc/api/admin/me', identity);
      expect(res.status, name).toBe(401);
      expect(await code(res), name).toBe('signed_out');
      expect(res.headers.getSetCookie(), name).toEqual([]);
      if (reason !== '') {
        const line = e.lines.find(
          (l) => l.includes('platform identity refused') && l.includes(`"${reason}"`),
        );
        expect(line, name).toBeDefined();
      }
      if (identity !== null) for (const l of e.lines) expect(l, name).not.toContain(identity.slice(0, 60));
    }
    expect(e.lines.join('')).not.toContain('abcdefghijklmnop0123');
    expect(await sessionRows()).toBe(0);
  });

  it('answers 401 to a good token of someone who is not staff', async () => {
    const e = await platformEnv();
    const res = await e.request('GET', '/s/abc/api/admin/me', token('200000000000000099'));
    expect(res.status).toBe(401);
    expect(await code(res)).toBe('signed_out');
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('ignores a valid session cookie', async () => {
    const e = await platformEnv();
    const cookie = await e.signIn('dax');
    expect(await sessionRows()).toBe(1);
    const res = await e.request('GET', '/s/abc/api/admin/me', null, { cookie });
    expect(res.status).toBe(401);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await sessionRows()).toBe(1);
  });

  it('has no sign-in, hand-off or sign-out route', async () => {
    const e = await platformEnv();
    const id = token(PERSONAS.dax.id);
    for (const [method, path] of [
      ['GET', '/s/abc/auth/discord/login'],
      ['GET', '/s/abc/auth/test/login?as=dax'],
      ['GET', '/s/abc/auth/portal/xyz'],
      ['POST', '/s/abc/auth/logout'],
    ] as const) {
      const res = await e.request(method, path, id);
      expect(res.status, path).toBe(404);
      expect(res.headers.getSetCookie(), path).toEqual([]);
    }
    expect(await sessionRows()).toBe(0);
  });

  it('lets a change through with the identity and counts the changes per subject', async () => {
    const e = await platformEnv();
    const dax = token(PERSONAS.dax.id);
    for (let i = 0; i < 60; i++) {
      const res = await e.request('POST', '/s/abc/api/admin/probe', dax);
      expect(res.status).toBe(200);
      expect(res.headers.getSetCookie()).toEqual([]);
    }
    const over = await e.request('POST', '/s/abc/api/admin/probe', dax);
    expect(over.status).toBe(429);
    expect(await code(over)).toBe('rate_limited');
    // Another subject has its own count; a new token of the same subject shares the count of its subject.
    expect((await e.request('POST', '/s/abc/api/admin/probe', token(PERSONAS.vik.id))).status).toBe(200);
    expect(
      (
        await e.request(
          'POST',
          '/s/abc/api/admin/probe',
          token(PERSONAS.dax.id, { jti: 'zzzzzzzzzzzzzzzzzzzz' }),
        )
      ).status,
    ).toBe(429);
  });

  it('opens the stream with the identity', async () => {
    const e = await platformEnv();
    const res = await e.request('GET', '/s/abc/api/admin/stream', token(PERSONAS.dax.id));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/event-stream');
    expect(res.headers.getSetCookie()).toEqual([]);
    await e.closeStreams();
  });

  it('asks for the IP of the client on no route', async () => {
    const e = await platformEnv();
    clientIpSpy.mockClear();
    const routes = new Set(
      e.app.routes
        .filter((r) => r.method !== 'ALL' && !r.path.includes('*'))
        .map((r) => `${r.method} ${r.path.replace(/:[^/]+/g, 'x')}`),
    );
    expect(routes.size).toBeGreaterThan(20);
    // Every route once, with a good identity (the persona changes so none passes the changes a minute), the headers
    // of a change, and an IP: a limit per IP behind the staff check would run clientIp.
    const personas = [PERSONAS.root, PERSONAS.vik, PERSONAS.dax, PERSONAS.mira];
    let n = 0;
    for (const route of routes) {
      const [method, path] = route.split(' ') as [string, string];
      const res = await e.request(method, `/s/abc${path}`, token(personas[n++ % personas.length]!.id), {
        'CF-Connecting-IP': '203.0.113.7',
      });
      expect(res.status, route).not.toBe(401);
      expect(res.status, route).not.toBe(429);
    }
    await e.closeStreams();
    expect(clientIpSpy).not.toHaveBeenCalled();
    const login = await e.request('GET', '/s/abc/auth/test/login?as=dax', null, {
      'CF-Connecting-IP': '203.0.113.7',
    });
    expect(login.status).toBe(404);
  });

  it('closes a stream whose subject is no longer staff', async () => {
    const e = await platformEnv({ sse: { recheckMs: 20 } });
    const res = await e.request('GET', '/s/abc/api/admin/stream', token(PERSONAS.dax.id));
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const until = async (re: RegExp) => {
      while (!re.test(text)) {
        const { done, value } = await reader.read();
        if (done) return `${text}<end>`;
        text += decoder.decode(value);
      }
      return text;
    };
    await until(/retry: 5000/);
    await e.gw.removeRoles(PERSONAS.dax.id, [await e.role('r4', e.elm.id)]);
    expect(await until(/never/)).toContain('event: signed_out\ndata: {}\n\n<end>');
  });

  it('logs why the instance refuses a good identity, never the token', async () => {
    const e = await platformEnv();
    e.gw.addMember('200000000000000050', {
      displayName: 'Plain',
      roleIds: [await e.role('member', e.elm.id)],
    });
    for (const [sub, reason] of [
      ['200000000000000050', 'not_staff'],
      ['200000000000000099', 'not_in_server'],
    ] as const) {
      const identity = token(sub);
      const res = await e.request('GET', '/s/abc/api/admin/me', identity);
      expect(res.status, reason).toBe(401);
      expect(await code(res), reason).toBe('signed_out');
      expect(res.headers.getSetCookie(), reason).toEqual([]);
      expect(e.lines.some((l) => l.includes('platform identity refused') && l.includes(`"${reason}"`))).toBe(
        true,
      );
      expect(e.lines.join('')).not.toContain(identity.slice(0, 60));
    }
  });

  describe.each([
    [4096, 'signature'],
    [4097, 'malformed'],
  ] as const)('a header of %i characters', (length, reason) => {
    it(`is refused as ${reason}: over 4096 before verifying, exactly 4096 verified`, async () => {
      const e = await platformEnv();
      const good = token(PERSONAS.dax.id);
      const res = await e.request('GET', '/s/abc/api/admin/me', `${good}${'a'.repeat(length - good.length)}`);
      expect(res.status).toBe(401);
      expect(e.lines.some((l) => l.includes('platform identity refused') && l.includes(`"${reason}"`))).toBe(
        true,
      );
    });
  });
});
