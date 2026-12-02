import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import {
  forgetSession,
  goToSignIn,
  hadSession,
  leaveTo,
  rememberSession,
  safeReturnTo,
  signInSearch,
} from '@portal/lib/session';

/** A localStorage of one tab (Node has none). */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (i) => [...items.keys()][i] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, String(value)),
  };
}

function openPage(pathname: string, search = '') {
  const assign = vi.fn();
  vi.stubGlobal('window', { location: { pathname, search, assign } });
  return assign;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  forgetSession();
});
afterEach(() => vi.unstubAllGlobals());

describe('goToSignIn (portal)', () => {
  it('sends a first visit to Sign in without saying that a session ended', () => {
    const assign = openPage('/portal/profile', '?a=1');
    goToSignIn(new QueryClient());
    expect(assign).toHaveBeenCalledWith('/portal/signin?returnTo=%2Fportal%2Fprofile%3Fa%3D1');
  });

  it('says "Your session has ended" when this browser had a session, and clears the cache', () => {
    rememberSession();
    const assign = openPage('/portal/giftcodes');
    const client = new QueryClient();
    client.setQueryData(['portal', 'me'], { name: 'Dax' });
    goToSignIn(client);
    expect(assign).toHaveBeenCalledWith('/portal/signin?error=signed_out&returnTo=%2Fportal%2Fgiftcodes');
    expect(client.getQueryData(['portal', 'me'])).toBeUndefined();
  });

  it('forgets the session after Sign out and remembers it when the storage is blocked', () => {
    rememberSession();
    expect(hadSession()).toBe(true);
    forgetSession();
    expect(hadSession()).toBe(false);
    vi.stubGlobal('localStorage', undefined);
    rememberSession();
    expect(hadSession()).toBe(true);
  });

  it('never leaves a public page', () => {
    for (const path of ['/portal/signin', '/portal/link', '/portal/register']) {
      const assign = openPage(path);
      goToSignIn(new QueryClient());
      expect(assign).not.toHaveBeenCalled();
    }
  });

  it('keeps the address of Sign out when a 401 still in flight comes after it', () => {
    rememberSession();
    const assign = openPage('/portal/more');
    forgetSession();
    leaveTo('/portal/signin');
    goToSignIn(new QueryClient());
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/portal/signin');
  });
});

describe('returnTo', () => {
  it('builds the search of Sign in', () => {
    expect(signInSearch('/portal/profile', false)).toBe('?returnTo=%2Fportal%2Fprofile');
    expect(signInSearch('/portal/profile', true)).toBe('?error=signed_out&returnTo=%2Fportal%2Fprofile');
  });

  it('accepts only paths of the portal', () => {
    expect(safeReturnTo('/portal/giftcodes')).toBe('/portal/giftcodes');
    expect(safeReturnTo('/portal/profile?tab=1#x')).toBe('/portal/profile?tab=1#x');
    expect(safeReturnTo('/portal')).toBe('/portal');
  });

  it.each([
    null,
    '',
    '/admin/overview',
    '//evil.example/portal',
    '/portal//evil.example',
    '/portal/\\evil',
    'https://evil.example/portal/',
    '/portalx',
    '/portal/signin?returnTo=/portal/',
    '/portal/link',
    '/portal/\nx',
    '/portal/../admin/x',
    '/portal/a/../../admin',
    '/portal/%2e%2e/admin',
    '/portal/%2E./admin',
    '/portal/..?x=1',
  ])('falls back to the start page for %j', (value) => {
    expect(safeReturnTo(value)).toBe('/portal/');
  });
});
