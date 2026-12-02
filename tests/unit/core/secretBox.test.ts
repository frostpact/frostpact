import { describe, expect, it } from 'vitest';
import { deriveKey } from '../../../src/core/web/cookies.ts';
import { openSecret, SecretBoxError, sealSecret } from '../../../src/core/secretBox.ts';

const key = deriveKey('client-secret', 'bridge-webhook');
const TOKEN = 'abcDEF123_-tokenOfAWebhook';
const AAD = 'portal-channel:1';
const parts = (s: string) => s.split('.') as [string, string, string, string];
const b64 = (bytes: Buffer) => bytes.toString('base64url');

describe('secretBox (AES-256-GCM)', () => {
  it('opens what it sealed, with a new IV every time and without the secret in clear', () => {
    const a = sealSecret(TOKEN, key, 'portal-channel:1');
    const b = sealSecret(TOKEN, key, 'portal-channel:1');
    expect(a).not.toBe(b);
    expect(a).toMatch(/^v1\.[\w-]{16}\.[\w-]{22}\.[\w-]+$/);
    expect(a).not.toContain(TOKEN);
    expect(openSecret(a, key, 'portal-channel:1')).toBe(TOKEN);
  });

  it.each([
    ['another channel', (s: string) => openSecret(s, key, 'portal-channel:2')],
    ['another key', (s: string) => openSecret(s, deriveKey('rotated', 'bridge-webhook'), 'portal-channel:1')],
    [
      'a changed byte',
      (s: string) =>
        openSecret(`${s.slice(0, -2)}${s.at(-2) === 'A' ? 'B' : 'A'}${s.at(-1)}`, key, 'portal-channel:1'),
    ],
    ['another version', (s: string) => openSecret(s.replace(/^v1/, 'v2'), key, 'portal-channel:1')],
    ['a text that is not sealed', () => openSecret('plain', key, 'portal-channel:1')],
    [
      'a tag cut to 12 bytes',
      (s: string) => {
        const [v, iv, tag, data] = parts(s);
        return openSecret(
          [v, iv, b64(Buffer.from(tag, 'base64url').subarray(0, 12)), data].join('.'),
          key,
          AAD,
        );
      },
    ],
    ['data without its last character', (s: string) => openSecret(s.slice(0, -1), key, AAD)],
    [
      'an IV with one byte changed',
      (s: string) => {
        const [v, iv, tag, data] = parts(s);
        const bytes = Buffer.from(iv, 'base64url');
        bytes[0] = bytes[0]! ^ 0xff;
        return openSecret([v, b64(bytes), tag, data].join('.'), key, AAD);
      },
    ],
  ])('refuses %s', (_name, open) => {
    const sealed = sealSecret(TOKEN, key, 'portal-channel:1');
    expect(() => open(sealed)).toThrow(SecretBoxError);
  });

  it('refuses a key that is not 32 bytes, when sealing and when opening', () => {
    const short = Buffer.alloc(16, 1);
    expect(() => sealSecret(TOKEN, short, AAD)).toThrow(SecretBoxError);
    expect(() => sealSecret(TOKEN, short, AAD)).toThrow('the key must be 32 bytes');
    const sealed = sealSecret(TOKEN, key, AAD);
    expect(() => openSecret(sealed, short, AAD)).toThrow('the key must be 32 bytes');
  });

  it('refuses an IV that is not 12 bytes and a tag that is not 16 before it tries to open', () => {
    const [v, iv, tag, data] = parts(sealSecret(TOKEN, key, AAD));
    const ivOf8 = b64(Buffer.from(iv, 'base64url').subarray(0, 8));
    expect(() => openSecret([v, ivOf8, tag, data].join('.'), key, AAD)).toThrow(
      'not a sealed secret of this version',
    );
    const tagOf12 = b64(Buffer.from(tag, 'base64url').subarray(0, 12));
    expect(() => openSecret([v, iv, tagOf12, data].join('.'), key, AAD)).toThrow(
      'not a sealed secret of this version',
    );
  });
});
