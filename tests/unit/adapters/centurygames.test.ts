import { describe, expect, it, vi } from 'vitest';
import { CenturyGamesRedeemer, signedForm } from '../../../src/adapters/centurygames.ts';
import type { RedeemResult } from '../../../src/adapters/giftCodes.ts';

const USER_AGENT =
  'Frostpact/test (+https://github.com/frostpact/frostpact; alliance gift code redeemer; one request at a time)';
const request = { fid: '123456789', kid: 1234, code: 'ABC2026' };
const SIGN_KEY = 'test-sign-key';
const t0 = new Date(1_800_000_000_000);

function redeemer(answer: () => Promise<Response>, opts: { signKey?: string; now?: () => Date } = {}) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => answer());
  const centuryGames = new CenturyGamesRedeemer({
    userAgent: USER_AGENT,
    fetch: fetch as unknown as typeof globalThis.fetch,
    now: opts.now ?? (() => t0),
    signKey: opts.signKey ?? SIGN_KEY,
  });
  return { fetch, centuryGames };
}

const json =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** An answer with this err_code, the way the API writes it (msg with a final dot). */
const errCode = (err_code: number, msg = 'SOMETHING.') => json({ code: 1, data: [], msg, err_code });

const result = async (answer: () => Promise<Response>): Promise<RedeemResult> =>
  redeemer(answer).centuryGames.redeem(request);

/** The sign of `request` sent at `time`: signedForm, which its own test checks against a known md5. */
const signOf = (time: string, key: string) =>
  signedForm({ fid: request.fid, cdk: request.code, kid: String(request.kid), time }, key).get('sign');

describe('signedForm', () => {
  it('signs k=v sorted by key and joined by &, with the key appended', () => {
    // md5("a=1&b=2k")
    expect(signedForm({ b: '2', a: '1' }, 'k').get('sign')).toBe('af97cb1e07cd9f9f1279e0bae215015d');
  });
});

describe('CenturyGamesRedeemer', () => {
  it('posts the signed form of the official page with an honest User-Agent and nothing more', async () => {
    const { fetch, centuryGames } = redeemer(json({ code: 0, data: [], msg: 'SUCCESS', err_code: 20000 }));
    expect(await centuryGames.redeem(request)).toEqual({ kind: 'success' });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe('https://wos-giftcode-api.centurygame.com/api/gift_code');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT,
      Origin: 'https://wos-giftcode.centurygame.com',
      Referer: 'https://wos-giftcode.centurygame.com/',
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const body = init?.body as URLSearchParams;
    expect(Object.fromEntries(body)).toEqual({
      sign: signOf('1800000000', SIGN_KEY),
      fid: '123456789',
      cdk: 'ABC2026',
      kid: '1234',
      time: '1800000000',
    });
  });

  it('takes the time again at every request, and uses the key from the configuration', async () => {
    let now = t0;
    const { fetch, centuryGames } = redeemer(json({ err_code: 20000 }), { now: () => now });
    await centuryGames.redeem(request);
    now = new Date(t0.getTime() + 60_000);
    await centuryGames.redeem(request);
    const bodies = fetch.mock.calls.map(([, init]) => Object.fromEntries(init?.body as URLSearchParams));
    expect(bodies.map((b) => [b.time, b.sign])).toEqual([
      ['1800000000', signOf('1800000000', SIGN_KEY)],
      ['1800000060', signOf('1800000060', SIGN_KEY)],
    ]);
    const custom = redeemer(json({ err_code: 20000 }), { signKey: 'other-key' });
    await custom.centuryGames.redeem(request);
    const [, init] = custom.fetch.mock.calls[0] ?? [];
    expect((init?.body as URLSearchParams).get('sign')).toBe(signOf('1800000000', 'other-key'));
  });

  it('reads the observed answers by their err_code', async () => {
    expect(await result(json({ code: 0, data: [], msg: 'SUCCESS', err_code: 20000 }))).toEqual({
      kind: 'success',
    });
    expect(await result(json({ code: 1, data: [], msg: 'RECEIVED.', err_code: 40008 }))).toEqual({
      kind: 'already_claimed',
    });
    expect(await result(json({ code: 1, data: [], msg: 'CDK NOT FOUND.', err_code: 40014 }))).toEqual({
      kind: 'invalid_code',
    });
    expect(await result(json({ code: 1, data: [], msg: 'USER INFO ERROR.', err_code: 40020 }))).toEqual({
      kind: 'wrong_state',
    });
  });

  it('reads the other known err_codes, whatever the text says', async () => {
    expect(await result(errCode(40011, 'SAME TYPE EXCHANGE.'))).toEqual({ kind: 'already_claimed' });
    expect(await result(errCode(40007, 'TIME ERROR.'))).toEqual({ kind: 'expired' });
    expect(await result(errCode(40005, 'USED.'))).toEqual({ kind: 'used_up' });
    expect(await result(errCode(40006))).toEqual({ kind: 'not_eligible', reason: 'furnace level too low' });
    expect(await result(errCode(40017))).toEqual({ kind: 'not_eligible', reason: 'needs a purchase' });
    expect(await result(errCode(40018))).toEqual({ kind: 'not_eligible', reason: 'needs a VIP level' });
    expect(await result(errCode(40019, 'TOO FREQUENT.'))).toEqual({ kind: 'too_frequent' });
    expect(await result(errCode(40004, 'TIMEOUT RETRY.'))).toEqual({
      kind: 'unavailable',
      reason: 'timeout, retry (40004)',
    });
    // The err_code wins over a misleading text.
    expect(await result(errCode(40008, 'SUCCESS'))).toEqual({ kind: 'already_claimed' });
  });

  it('treats rate limits, server errors, timeouts and network errors as unavailable', async () => {
    expect(await result(json({}, 429))).toEqual({ kind: 'unavailable', reason: 'HTTP 429' });
    expect(await result(json({}, 503))).toEqual({ kind: 'unavailable', reason: 'HTTP 503' });
    expect(
      await result(async () => {
        throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
      }),
    ).toEqual({ kind: 'unavailable', reason: 'timeout' });
    expect(
      await result(async () => {
        throw new TypeError('fetch failed');
      }),
    ).toEqual({ kind: 'unavailable', reason: 'network error' });
  });

  it('stops on a 403, a captcha, a verification request or a rejected signature', async () => {
    expect(await result(async () => new Response('Forbidden', { status: 403 }))).toEqual({
      kind: 'blocked',
      reason: 'HTTP 403',
    });
    expect(await result(errCode(40101, 'Please complete the CAPTCHA.'))).toEqual({
      kind: 'blocked',
      reason:
        'the answer asks for a check: {"code":1,"data":[],"msg":"Please complete the CAPTCHA.","err_code":40101}',
    });
    expect(
      await result(
        async () => new Response('<html><body>Verify you are human</body></html>', { status: 200 }),
      ),
    ).toEqual({
      kind: 'blocked',
      reason: 'the answer asks for a check: <html><body>Verify you are human</body></html>',
    });
    expect(await result(errCode(40001, 'SIGN ERROR'))).toMatchObject({ kind: 'blocked' });
  });

  it('stops on a verification page whatever the HTTP status, and a plain 429 or 503 stays unavailable', async () => {
    const page = '<html><body>Just a moment... Verify you are human</body></html>';
    for (const status of [429, 503]) {
      expect(await result(async () => new Response(page, { status }))).toEqual({
        kind: 'blocked',
        reason: `the answer asks for a check: ${page}`,
      });
    }
    expect(
      await result(async () => new Response('<html>Service Unavailable</html>', { status: 503 })),
    ).toEqual({ kind: 'unavailable', reason: 'HTTP 503' });
    expect(await result(async () => new Response('Too Many Requests', { status: 429 }))).toEqual({
      kind: 'unavailable',
      reason: 'HTTP 429',
    });
  });

  it('reports anything else as unknown, with a short detail', async () => {
    expect(await result(errCode(40099, 'NEW THING.'))).toEqual({
      kind: 'unknown',
      detail: 'err_code 40099: NEW THING.',
    });
    expect(await result(async () => new Response('not json', { status: 200 }))).toEqual({
      kind: 'unknown',
      detail: 'unexpected answer: not json',
    });
    expect(await result(async () => new Response('x'.repeat(500), { status: 400 }))).toEqual({
      kind: 'unknown',
      detail: `HTTP 400: ${'x'.repeat(100)}…`,
    });
  });
});
