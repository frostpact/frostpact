import { describe, expect, it } from 'vitest';
import { platformKey, verifyPlatformToken } from '../../../../src/core/web/platformToken.ts';
import { signPlatformToken, testPlatformKeys } from '../../../helpers/platformTokens.ts';

const now = new Date('2026-12-10T12:00:00Z');
const t = 1796904000;
const audience = 'https://example.org/s/abc';
const good = { aud: audience, sub: '123456789012345678', iat: t - 5, exp: t + 55, jti: 'abcdefghijklmnop' };

const keys = testPlatformKeys();
const other = testPlatformKeys();
const key = platformKey(keys.publicKey);
const sign = (claims: Record<string, unknown>, header?: Record<string, unknown>) =>
  signPlatformToken(keys.privateKey, claims, header);
const check = (token: string) => verifyPlatformToken(token, [key], audience, now);

const valid = sign(good);
const [h, p, s] = valid.split('.') as [string, string, string];
const forged = Buffer.from(JSON.stringify({ ...good, sub: '223456789012345678' })).toString('base64url');

describe('verifyPlatformToken', () => {
  it.each([
    ['a good token', valid, { ok: true, claims: { sub: good.sub, jti: good.jti, exp: good.exp } }],
    ['signed by another key', signPlatformToken(other.privateKey, good), { ok: false, reason: 'signature' }],
    [
      'another audience',
      sign({ ...good, aud: 'https://example.org/s/xyz' }),
      { ok: false, reason: 'audience' },
    ],
    ['another algorithm', sign(good, { alg: 'HS256', typ: 'JWT' }), { ok: false, reason: 'algorithm' }],
    ['expired', sign({ ...good, iat: t - 100, exp: t - 50 }), { ok: false, reason: 'expired' }],
    ['too long a life', sign({ ...good, exp: good.iat + 61 }), { ok: false, reason: 'too_long' }],
    [
      'issued in the future',
      sign({ ...good, iat: t + 31, exp: t + 61 }),
      { ok: false, reason: 'not_yet_valid' },
    ],
    ['not a Discord user', sign({ ...good, sub: 'abc' }), { ok: false, reason: 'subject' }],
    ['a changed payload', `${h}.${forged}.${s}`, { ok: false, reason: 'signature' }],
    ['two segments', `${h}.${p}`, { ok: false, reason: 'malformed' }],
    ['a wrong signature', `${h}.${p}.${'A'.repeat(86)}`, { ok: false, reason: 'signature' }],
  ])('%s', (_name, token, expected) => {
    expect(check(token)).toEqual(expected);
  });

  it('accepts a token signed by either of two keys (the current one and the next)', () => {
    const next = platformKey(other.publicKey);
    const byNext = signPlatformToken(other.privateKey, good);
    expect(verifyPlatformToken(byNext, [key, next], audience, now)).toEqual({
      ok: true,
      claims: { sub: good.sub, jti: good.jti, exp: good.exp },
    });
    expect(verifyPlatformToken(valid, [key, next], audience, now).ok).toBe(true);
    expect(verifyPlatformToken(byNext, [key], audience, now)).toEqual({ ok: false, reason: 'signature' });
  });

  it('gives the nonce of a code of the portal, and refuses one of the wrong form', () => {
    const nonce = 'n'.repeat(43);
    expect(check(sign({ ...good, nonce }))).toEqual({
      ok: true,
      claims: { sub: good.sub, jti: good.jti, exp: good.exp, nonce },
    });
    for (const bad of ['short', 'x'.repeat(65), 'with space 0123456789', 42, null])
      expect(check(sign({ ...good, nonce: bad })), String(bad)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('refuses an exp equal to now', () => {
    expect(check(sign({ ...good, exp: t }))).toEqual({ ok: false, reason: 'expired' });
  });

  it('accepts an iat 30 seconds ahead', () => {
    expect(check(sign({ ...good, iat: t + 30, exp: t + 60 })).ok).toBe(true);
  });

  it('refuses a jti of 15 characters', () => {
    expect(check(sign({ ...good, jti: 'abcdefghijklmno' }))).toEqual({ ok: false, reason: 'malformed' });
  });

  it('refuses a payload that is an array', () => {
    expect(check(sign([good] as unknown as Record<string, unknown>))).toEqual({
      ok: false,
      reason: 'malformed',
    });
  });

  it('refuses an audience that is an array', () => {
    expect(check(sign({ ...good, aud: [audience] }))).toEqual({ ok: false, reason: 'audience' });
  });
});

describe('platformKey', () => {
  it('throws on a string that is not a key', () => {
    expect(() => platformKey('not-a-key')).toThrow();
  });
});
