import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import {
  hadSessionKey,
  forgetSession,
  goToSignIn,
  hadSession,
  leaveTo,
  rememberSession,
} from '@admin/api/session';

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

describe('goToSignIn', () => {
  it('sends a first visit to Sign in without saying that a session ended', () => {
    const assign = openPage('/admin/settings', '?a=1');
    const client = new QueryClient();
    goToSignIn(client);
    expect(assign).toHaveBeenCalledWith('/admin/login?returnTo=%2Fadmin%2Fsettings%3Fa%3D1');
  });

  it('says "Your session has ended" when this browser had a session', () => {
    rememberSession();
    const assign = openPage('/admin/settings', '?a=1');
    const client = new QueryClient();
    client.setQueryData(['me'], { discordName: 'Dax' });
    goToSignIn(client);
    expect(assign).toHaveBeenCalledWith('/admin/login?error=signed_out&returnTo=%2Fadmin%2Fsettings%3Fa%3D1');
    expect(client.getQueryData(['me'])).toBeUndefined();
  });

  it('remembers the session in every tab, and forgets it after Sign out', () => {
    rememberSession();
    expect(localStorage.length).toBe(1);
    expect(hadSession()).toBe(true);
    forgetSession();
    expect(hadSession()).toBe(false);
    const assign = openPage('/admin/overview');
    goToSignIn(new QueryClient());
    expect(assign).toHaveBeenCalledWith('/admin/login?returnTo=%2Fadmin%2Foverview');
  });

  it('remembers the session of the tab when the storage is blocked', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(hadSession()).toBe(false);
    rememberSession();
    expect(hadSession()).toBe(true);
  });

  it('keeps the address of Sign out when a 401 still in flight comes after it', () => {
    rememberSession();
    const assign = openPage('/admin/members/7c1d9e22-5b3f-4a60-8d17-2e9f4a6b8c01');
    forgetSession();
    leaveTo('/admin/login');
    goToSignIn(new QueryClient());
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/admin/login');
  });

  it('never leaves Sign in itself', () => {
    const assign = openPage('/admin/login', '?error=denied');
    goToSignIn(new QueryClient());
    expect(assign).not.toHaveBeenCalled();
  });

  it('keeps the key of the root as it was and gives each base its own', () => {
    expect(hadSessionKey('/')).toBe('admin-had-session');
    expect(hadSessionKey('/s/a/')).toBe('admin-had-session:/s/a/');
    expect(hadSessionKey('/s/b/')).not.toBe(hadSessionKey('/s/a/'));
  });
});
