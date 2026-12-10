import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

/** A key pair of a test platform: the public key as PLATFORM_PUBLIC_KEY expects it (base64url, 32 bytes). */
export function testPlatformKeys(): { publicKey: string; privateKey: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { publicKey: publicKey.export({ format: 'jwk' }).x as string, privateKey };
}

const segment = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/** A token as the platform signs it (a JWT, EdDSA); `header` replaces the default one in the tests that need it. */
export function signPlatformToken(
  privateKey: KeyObject,
  claims: Record<string, unknown>,
  header: Record<string, unknown> = { alg: 'EdDSA', typ: 'JWT' },
): string {
  const input = `${segment(header)}.${segment(claims)}`;
  return `${input}.${sign(null, Buffer.from(input), privateKey).toString('base64url')}`;
}
