import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ensureSubscription,
  hasPushMark,
  keyBytes,
  onPushSynced,
  PUSH_MARK_PREFIX,
  pushSupport,
  sameKey,
  setPushMark,
  subscriptionBody,
  syncPush,
  type PushEnv,
} from '@portal/lib/push';

// The same shape as FAKE_VAPID_PUBLIC_KEY of tests/fakes/fakePushSender.ts: 0x04 and 64 bytes of 7.
const KEY = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url');
const OTHER = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString('base64url');

const env = (extra: Partial<PushEnv> = {}): PushEnv => ({
  hasPush: true,
  permission: 'default',
  ios: false,
  standalone: false,
  ...extra,
});

describe('pushSupport', () => {
  it('is off without a key of the server', () => {
    expect(pushSupport(env(), null)).toBe('off');
  });
  it('asks an iPhone that is not installed to install, even without PushManager', () => {
    expect(pushSupport(env({ ios: true, hasPush: false }), KEY)).toBe('install');
  });
  it('is ready on an installed iPhone with push', () => {
    expect(pushSupport(env({ ios: true, standalone: true }), KEY)).toBe('ready');
  });
  it('is unsupported without push, blocked when denied, ready otherwise', () => {
    expect(pushSupport(env({ hasPush: false }), KEY)).toBe('unsupported');
    expect(pushSupport(env({ permission: 'denied' }), KEY)).toBe('blocked');
    expect(pushSupport(env(), KEY)).toBe('ready');
  });
});

describe('keys', () => {
  it('reads a public key of 87 characters as 65 bytes starting with 0x04', () => {
    expect(KEY).toHaveLength(87);
    const bytes = keyBytes(KEY);
    expect(bytes).toHaveLength(65);
    expect(bytes[0]).toBe(4);
  });
  it('compares the bytes of two keys', () => {
    const a = keyBytes(KEY);
    expect(sameKey(a.buffer, a)).toBe(true);
    expect(sameKey(keyBytes(OTHER).buffer, a)).toBe(false);
    expect(sameKey(new Uint8Array(10).buffer, a)).toBe(false);
    expect(sameKey(null, a)).toBe(false);
  });
});

describe('subscriptionBody', () => {
  it('drops expirationTime and anything else', () => {
    const body = subscriptionBody(
      { endpoint: 'https://p.test/1', expirationTime: null, keys: { p256dh: 'a', auth: 'b' } },
      'en',
    );
    expect(body).toEqual({ endpoint: 'https://p.test/1', keys: { p256dh: 'a', auth: 'b' }, language: 'en' });
  });
  it('gives null for a subscription without keys', () => {
    expect(subscriptionBody({ endpoint: 'https://p.test/1' }, 'en')).toBeNull();
  });
});

describe('push mark', () => {
  const memory = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  };
  it('is per person and can be removed', () => {
    const store = memory();
    setPushMark('a', true, store);
    expect(hasPushMark('a', store)).toBe(true);
    expect(hasPushMark('b', store)).toBe(false);
    setPushMark('a', false, store);
    expect(hasPushMark('a', store)).toBe(false);
  });
  it('is false, without errors, when the storage throws', () => {
    const boom = () => {
      throw new Error('blocked');
    };
    expect(hasPushMark('a', { getItem: boom })).toBe(false);
    expect(() => setPushMark('a', true, { setItem: boom, removeItem: boom })).not.toThrow();
  });
});

describe('ensureSubscription', () => {
  const made = { endpoint: 'new' } as PushSubscription;
  const reg = (current: unknown) => {
    const subscribe = vi.fn(() => Promise.resolve(made));
    return {
      subscribe,
      reg: { pushManager: { getSubscription: () => Promise.resolve(current), subscribe } } as never,
    };
  };

  it('reuses a subscription made with the same key', async () => {
    const current = { options: { applicationServerKey: keyBytes(KEY).buffer }, unsubscribe: vi.fn() };
    const { reg: r, subscribe } = reg(current);
    expect(await ensureSubscription(r, KEY)).toBe(current);
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('drops a subscription made with another key and makes a new one', async () => {
    const current = { options: { applicationServerKey: keyBytes(OTHER).buffer }, unsubscribe: vi.fn() };
    const { reg: r, subscribe } = reg(current);
    expect(await ensureSubscription(r, KEY)).toBe(made);
    expect(current.unsubscribe).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledOnce();
  });

  it('makes one when there is none', async () => {
    const { reg: r, subscribe } = reg(null);
    expect(await ensureSubscription(r, KEY)).toBe(made);
    expect(subscribe).toHaveBeenCalledOnce();
  });
});

describe('syncPush tells the switch when it renewed the subscription', () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  /** A browser with the permission, the registration of the portal, a subscription with the key, and the mark or not. */
  function browser(mark: boolean) {
    const marks = new Map<string, string>(mark ? [[`${PUSH_MARK_PREFIX}a`, '1']] : []);
    const endpoint = 'https://fcm.googleapis.com/fcm/send/x';
    const current = {
      endpoint,
      options: { applicationServerKey: keyBytes(KEY).buffer },
      unsubscribe: vi.fn(),
      toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
    };
    const reg = { pushManager: { getSubscription: () => Promise.resolve(current), subscribe: vi.fn() } };
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => marks.get(k) ?? null,
        setItem: (k: string, v: string) => void marks.set(k, v),
        removeItem: (k: string) => void marks.delete(k),
      },
    });
    vi.stubGlobal('Notification', { permission: 'granted' });
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: () => Promise.resolve(reg) } });
    const fetchMock = vi.fn(async (path: string) =>
      path === '/api/portal/push/key' ? json(200, { key: KEY }) : new Response(null, { status: 204 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }
  afterEach(() => vi.unstubAllGlobals());

  it('calls the listeners after telling the server, and no longer the one that left', async () => {
    const fetchMock = browser(true);
    const heard = vi.fn();
    const off = onPushSynced(heard);
    await syncPush('a', 'en');
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      '/api/portal/push/key',
      '/api/portal/push/subscriptions',
    ]);
    expect(heard).toHaveBeenCalledOnce();
    off();
    await syncPush('a', 'en');
    expect(heard).toHaveBeenCalledOnce();
  });

  it('calls nobody when this browser has no mark of the person', async () => {
    browser(false);
    const heard = vi.fn();
    const off = onPushSynced(heard);
    await syncPush('a', 'en');
    expect(heard).not.toHaveBeenCalled();
    off();
  });
});

describe('the name of the mark', () => {
  it('has no name of an installation', () => {
    expect(PUSH_MARK_PREFIX).toBe('portal-push:');
  });
});
