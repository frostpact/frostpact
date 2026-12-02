import { describe, expect, it } from 'vitest';
import {
  ADMIN_OAUTH_COOKIE,
  ADMIN_SESSION_COOKIE,
  deriveKey,
  PORTAL_OAUTH_COOKIE,
  PORTAL_SESSION_COOKIE,
  sign,
  verify,
} from '../../../../src/core/web/cookies.ts';
import { ADMIN_DISCORD_AREA } from '../../../../src/modules/admin/auth/discordLogin.ts';
import { PORTAL_DISCORD_AREA } from '../../../../src/modules/portal/routes/auth.ts';

describe('signed cookies', () => {
  const key = deriveKey('client-secret', 'admin oauth-state');

  it('verifies what it signed and refuses any change', () => {
    const signed = sign('eyJzIjoiYWJjIn0', key);
    expect(verify(signed, key)).toBe('eyJzIjoiYWJjIn0');
    expect(verify(signed.replace('eyJ', 'eyK'), key)).toBeNull();
    expect(verify(`${signed}x`, key)).toBeNull();
    expect(verify('no-dot', key)).toBeNull();
    expect(verify(signed, deriveKey('other-secret', 'admin oauth-state'))).toBeNull();
  });

  it('derives a different key for each use of the same secret', () => {
    expect(deriveKey('client-secret', 'a').equals(deriveKey('client-secret', 'a'))).toBe(true);
    expect(deriveKey('client-secret', 'a').equals(deriveKey('client-secret', 'b'))).toBe(false);
    expect(deriveKey('client-secret', 'a')).toHaveLength(32);
  });

  it('refuses to sign a value with a dot', () => {
    expect(() => sign('a.b', key)).toThrow(/dot/);
  });
});

describe('the technical names of the web areas', () => {
  it('names the cookies and the keys of the sign-in state without the name of an installation', () => {
    expect([ADMIN_SESSION_COOKIE, ADMIN_OAUTH_COOKIE, PORTAL_SESSION_COOKIE, PORTAL_OAUTH_COOKIE]).toEqual([
      '__Host-admin',
      '__Host-admin_oauth',
      '__Host-portal',
      '__Host-portal_oauth',
    ]);
    expect([ADMIN_DISCORD_AREA.keyInfo, PORTAL_DISCORD_AREA.keyInfo]).toEqual([
      'admin oauth-state',
      'portal oauth-state',
    ]);
  });
});
