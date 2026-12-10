import { createPublicKey, verify, type KeyObject } from 'node:crypto';

/**
 * What the platform signs: who signed in (`sub`, a Discord user id) for one address of this installation (`aud`), for
 * at most a minute. A JWT with the EdDSA algorithm (Ed25519), so the platform can make it with any JWT library.
 */
export interface PlatformClaims {
  sub: string;
  jti: string;
  exp: number;
  /** The nonce of the browser that started the sign-in of the portal (/auth/platform/login); the panel has none. */
  nonce?: string;
}

/** Why a token was refused, for the log: never the token itself. */
export type PlatformRefusal =
  'malformed' | 'algorithm' | 'signature' | 'audience' | 'subject' | 'too_long' | 'not_yet_valid' | 'expired';

/** The request header the platform puts the identity of the signed-in user in. */
export const PLATFORM_IDENTITY_HEADER = 'Frostpact-Identity';
/** The longest header the panel verifies: a longer one is refused as malformed (the verifier has no size cap). */
export const PLATFORM_IDENTITY_MAX_LENGTH = 4096;

/** The longest life of a token, from `iat` to `exp`, in seconds. */
export const PLATFORM_TOKEN_MAX_LIFE_S = 60;
/** How far ahead of this clock the platform's clock may be, in seconds. */
export const PLATFORM_CLOCK_SKEW_S = 30;

/**
 * The platform that signs who signed in (PLATFORM_PUBLIC_KEY and PLATFORM_URL): its public keys and its origin, where
 * people are sent to sign in and out.
 */
export interface PlatformAuth {
  publicKeys: readonly KeyObject[];
  url: string;
  /** PLATFORM_TOKEN, a secret: this installation's token at the platform. Credits are on only when it is set. */
  token?: string;
}

/** A public key of the platform from PLATFORM_PUBLIC_KEY: the 32 bytes of an Ed25519 key in base64url. */
export function platformKey(publicKey: string): KeyObject {
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' });
}

const SEGMENT = /^[A-Za-z0-9_-]+$/;
const SNOWFLAKE = /^\d{17,20}$/;
/** The form of a `jti` and of a `nonce`. */
const RANDOM_ID = /^[A-Za-z0-9_-]{16,64}$/;

function json(segment: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function signedBy(input: string, signature: string, key: KeyObject): boolean {
  try {
    return verify(null, Buffer.from(input), key, Buffer.from(signature, 'base64url'));
  } catch {
    return false;
  }
}

/**
 * Checks a token of the platform: the signature with one of its keys, then that it names this `audience`, a Discord
 * user, and a life of at most a minute that holds now (with 30 seconds of clock skew for `iat`).
 */
export function verifyPlatformToken(
  token: string,
  keys: readonly KeyObject[],
  audience: string,
  now: Date,
): { ok: true; claims: PlatformClaims } | { ok: false; reason: PlatformRefusal } {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every((p) => SEGMENT.test(p))) return { ok: false, reason: 'malformed' };
  const [h, p, s] = parts as [string, string, string];
  const header = json(h);
  const payload = json(p);
  if (header === null || payload === null) return { ok: false, reason: 'malformed' };
  if (header.alg !== 'EdDSA') return { ok: false, reason: 'algorithm' };
  if (!keys.some((key) => signedBy(`${h}.${p}`, s, key))) return { ok: false, reason: 'signature' };
  const { aud, sub, iat, exp, jti, nonce } = payload;
  if (aud !== audience) return { ok: false, reason: 'audience' };
  if (typeof sub !== 'string' || !SNOWFLAKE.test(sub)) return { ok: false, reason: 'subject' };
  if (
    typeof iat !== 'number' ||
    typeof exp !== 'number' ||
    !Number.isInteger(iat) ||
    !Number.isInteger(exp) ||
    typeof jti !== 'string' ||
    !RANDOM_ID.test(jti) ||
    (nonce !== undefined && (typeof nonce !== 'string' || !RANDOM_ID.test(nonce)))
  )
    return { ok: false, reason: 'malformed' };
  const t = Math.floor(now.getTime() / 1000);
  if (exp - iat > PLATFORM_TOKEN_MAX_LIFE_S || exp <= iat) return { ok: false, reason: 'too_long' };
  if (iat > t + PLATFORM_CLOCK_SKEW_S) return { ok: false, reason: 'not_yet_valid' };
  if (exp <= t) return { ok: false, reason: 'expired' };
  return { ok: true, claims: { sub, jti, exp, ...(typeof nonce === 'string' && { nonce }) } };
}
