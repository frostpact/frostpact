import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** A sealed secret that cannot be opened: tampered, of another record (`aad`), or sealed with another key. */
export class SecretBoxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretBoxError';
  }
}

const VERSION = 'v1';
/** AES-256: a key of 32 bytes; GCM: an IV of 12 bytes and a tag of 16, as sealSecret writes them. */
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** A key of another length is a mistake of the configuration: said as such, not as a RangeError of node:crypto. */
function checkKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) throw new SecretBoxError('the key must be 32 bytes');
}

/**
 * A secret kept in the database (the token of a webhook): AES-256-GCM, a random 12-byte IV, the
 * 16-byte tag; `aad` binds it to its row, so a token copied to another row does not open. Never log the result of
 * openSecret.
 */
export function sealSecret(plain: string, key: Buffer, aad: string): string {
  checkKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [
    VERSION,
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    data.toString('base64url'),
  ].join('.');
}

export function openSecret(sealed: string, key: Buffer, aad: string): string {
  checkKey(key);
  const notSealed = () => new SecretBoxError('not a sealed secret of this version');
  const [version, iv, tag, data, ...rest] = sealed.split('.');
  if (version !== VERSION || !iv || !tag || data === undefined || rest.length > 0) throw notSealed();
  const ivBytes = Buffer.from(iv, 'base64url');
  const tagBytes = Buffer.from(tag, 'base64url');
  // GCM takes an IV of any length, and a shorter tag would be checked on fewer bytes: only the shapes sealSecret writes.
  if (ivBytes.length !== IV_BYTES || tagBytes.length !== TAG_BYTES) throw notSealed();
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, ivBytes, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tagBytes);
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString(
      'utf8',
    );
  } catch {
    // The message of node:crypto says nothing useful and must not travel with the secret.
    throw new SecretBoxError('the sealed secret does not open');
  }
}
