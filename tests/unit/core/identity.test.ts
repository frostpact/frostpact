import { describe, expect, it } from 'vitest';
import { asIdentityId, isIdentityId, mention, PORTAL_TOKEN } from '../../../src/core/identity/types.ts';
import { testIdentity } from '../../helpers/people.ts';

describe('identity ids', () => {
  it('accepts uuids and refuses snowflakes and names', () => {
    expect(isIdentityId('0b6f3c1e-2a4d-4f5e-9a8b-1c2d3e4f5a6b')).toBe(true);
    expect(isIdentityId('100000000000000001')).toBe(false);
    expect(isIdentityId('u1')).toBe(false);
    expect(() => asIdentityId('100000000000000001')).toThrow('not an identity id');
  });

  it('canonicalises an uppercase uuid to lowercase', () => {
    const id = '0B6F3C1E-2A4D-4F5E-9A8B-1C2D3E4F5A6B';
    expect(isIdentityId(id)).toBe(true);
    expect(asIdentityId(id)).toBe('0b6f3c1e-2a4d-4f5e-9a8b-1c2d3e4f5a6b');
  });

  it('gives the same test identity for the same name, a valid uuid', () => {
    expect(testIdentity('r5')).toBe(testIdentity('r5'));
    expect(testIdentity('r5')).not.toBe(testIdentity('r4'));
    expect(isIdentityId(testIdentity('r5'))).toBe(true);
  });

  it('names a person with Discord by mention and one without by a portal token', () => {
    const id = testIdentity('p');
    expect(mention({ id, discordUserId: '100000000000000001' })).toBe('<@100000000000000001>');
    expect(mention({ id, discordUserId: null })).toBe(`<portal:${id}>`);
    expect(`x <portal:${id}> y`.replace(PORTAL_TOKEN, (_, u: string) => `[${u}]`)).toBe(`x [${id}] y`);
  });
});
