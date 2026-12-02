import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

/** The session cookie of the staff area. `__Host-`: Secure, Path=/, no Domain. */
export const ADMIN_SESSION_COOKIE = '__Host-admin';
/** The state of a Discord sign-in in progress. */
export const ADMIN_OAUTH_COOKIE = '__Host-admin_oauth';
/** The session cookie of the members' portal and the state of its Discord sign-in. */
export const PORTAL_SESSION_COOKIE = '__Host-portal';
export const PORTAL_OAUTH_COOKIE = '__Host-portal_oauth';

export const COOKIE_BASE = { httpOnly: true, secure: true, sameSite: 'Lax', path: '/' } as const;

/** A key for one use, derived from a secret the bot already has (HKDF-SHA256): no new secret to keep. */
export function deriveKey(secret: string, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), info, 32));
}

function mac(value: string, key: Buffer): string {
  return createHmac('sha256', key).update(value).digest('base64url');
}

/** `value.signature`, the signature an HMAC-SHA256 of the value in base64url. The value must not contain a dot. */
export function sign(value: string, key: Buffer): string {
  if (value.includes('.')) throw new Error('a signed value cannot contain a dot');
  return `${value}.${mac(value, key)}`;
}

/** The value of a signed text, or null when the signature does not match (compared in constant time). */
export function verify(signed: string, key: Buffer): string | null {
  const dot = signed.lastIndexOf('.');
  if (dot <= 0) return null;
  const value = signed.slice(0, dot);
  const given = Buffer.from(signed.slice(dot + 1));
  const expected = Buffer.from(mac(value, key));
  return given.length === expected.length && timingSafeEqual(given, expected) ? value : null;
}
