import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { configureClient } from '@shared/api/client';
import type { QueryClient } from '@tanstack/react-query';
import {
  addFarm,
  addFarmManual,
  deleteMyData,
  invalidateAfter,
  removeFarm,
  setAccountGiftcodes,
  setLanguage,
  signOut,
  signOutOthers,
  staffHandoff,
} from '@portal/api/mutations';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const noContent = () => new Response(null, { status: 204 });

function stubFetch(answer: Response) {
  const fetchMock = vi.fn().mockResolvedValue(answer);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** The path, the method, the CSRF header and the body of the only call. */
function sent(f: ReturnType<typeof vi.fn>) {
  expect(f).toHaveBeenCalledTimes(1);
  const [path, init] = f.mock.calls[0]! as [
    string,
    { method: string; headers: Record<string, string>; body: string },
  ];
  expect(init.headers['X-Portal']).toBe('1');
  return { path, method: init.method, body: JSON.parse(init.body) as unknown };
}

beforeAll(() => configureClient({ csrfHeader: 'X-Portal' }));
afterEach(() => vi.unstubAllGlobals());

describe('the calls of the member pages', () => {
  it('staffHandoff: POST /staff/handoff with the target, returns the url', async () => {
    const f = stubFetch(
      json(200, { url: 'https://panel.test/admin/requests?code=x', expiresAt: '2026-12-01T10:00:00Z' }),
    );
    await expect(staffHandoff('requests')).resolves.toBe('https://panel.test/admin/requests?code=x');
    expect(sent(f)).toEqual({ path: '/api/portal/staff/handoff', method: 'POST', body: { to: 'requests' } });
  });

  it('setLanguage: PUT /me/prefs', async () => {
    const f = stubFetch(json(200, {}));
    await setLanguage('tr');
    expect(sent(f)).toEqual({ path: '/api/portal/me/prefs', method: 'PUT', body: { language: 'tr' } });
  });

  it('signOutOthers: DELETE /me/devices/others', async () => {
    const f = stubFetch(json(200, { signedOut: 2 }));
    await expect(signOutOthers()).resolves.toEqual({ signedOut: 2 });
    expect(sent(f)).toMatchObject({ path: '/api/portal/me/devices/others', method: 'DELETE' });
  });

  it('addFarm: POST /accounts with the Player ID', async () => {
    const f = stubFetch(json(200, { kind: 'added', nickname: 'Farm', state: 5678 }));
    await addFarm('123456');
    expect(sent(f)).toEqual({ path: '/api/portal/accounts', method: 'POST', body: { fid: '123456' } });
  });

  it('addFarmManual: POST /accounts/manual with the state as digits', async () => {
    const f = stubFetch(json(200, { kind: 'added', nickname: 'Farm', state: 5678 }));
    await addFarmManual({ fid: '123456', nickname: 'Farm', state: '5678' });
    expect(sent(f)).toEqual({
      path: '/api/portal/accounts/manual',
      method: 'POST',
      body: { fid: '123456', nickname: 'Farm', state: '5678' },
    });
  });

  it('removeFarm: DELETE /accounts/:fid', async () => {
    const f = stubFetch(noContent());
    await removeFarm('123456');
    expect(sent(f)).toMatchObject({ path: '/api/portal/accounts/123456', method: 'DELETE' });
  });

  it('setAccountGiftcodes: PUT /accounts/:fid/giftcodes', async () => {
    const f = stubFetch(json(200, { count: 1 }));
    await setAccountGiftcodes({ fid: '123456', on: true });
    expect(sent(f)).toEqual({
      path: '/api/portal/accounts/123456/giftcodes',
      method: 'PUT',
      body: { on: true },
    });
  });

  it('deleteMyData: DELETE /me with the confirmation word', async () => {
    const f = stubFetch(noContent());
    await deleteMyData();
    expect(sent(f)).toEqual({ path: '/api/portal/me', method: 'DELETE', body: { confirm: 'DELETE' } });
  });

  it('signOut: POST /logout', async () => {
    const f = stubFetch(noContent());
    await signOut();
    expect(sent(f)).toMatchObject({ path: '/api/portal/logout', method: 'POST' });
  });
});

describe('what each change reads again', () => {
  function run(name: Parameters<typeof invalidateAfter>[1]) {
    const calls: unknown[] = [];
    const client = {
      invalidateQueries: (f: { queryKey: unknown }) => {
        calls.push(f.queryKey);
        return Promise.resolve();
      },
    } as unknown as QueryClient;
    void invalidateAfter(client, name);
    return calls;
  }

  it.each([
    ['setLanguage', [['portal', 'me']]],
    ['signOutOthers', [['portal', 'devices']]],
    [
      'addFarm',
      [
        ['portal', 'profile'],
        ['portal', 'giftcodes'],
      ],
    ],
    [
      'addFarmManual',
      [
        ['portal', 'profile'],
        ['portal', 'giftcodes'],
      ],
    ],
    [
      'removeFarm',
      [
        ['portal', 'profile'],
        ['portal', 'giftcodes'],
      ],
    ],
    [
      'setAccountGiftcodes',
      [
        ['portal', 'profile'],
        ['portal', 'giftcodes'],
      ],
    ],
  ] as const)('%s', (name, expected) => {
    expect(run(name)).toEqual(expected);
  });
});

describe('push on the way out', () => {
  afterEach(() => vi.doUnmock('@portal/lib/push'));

  it('sign out turns the push off first, and a failure there does not stop it', async () => {
    const order: string[] = [];
    vi.resetModules();
    vi.doMock('@portal/lib/push', () => ({
      turnOffPush: vi.fn(async (id: string, opts?: unknown) => {
        order.push(`off:${id}:${JSON.stringify(opts)}`);
        throw new Error('boom');
      }),
    }));
    const { logoutFlow } = await import('@portal/api/mutations');
    await logoutFlow('i1', async () => {
      order.push('signOut');
    });
    expect(order).toEqual(['off:i1:undefined', 'signOut']);
  });

  it('Delete my data turns it off after the deletion, without telling the server', async () => {
    const order: string[] = [];
    vi.resetModules();
    vi.doMock('@portal/lib/push', () => ({
      turnOffPush: vi.fn(async (id: string, opts?: unknown) => {
        order.push(`off:${id}:${JSON.stringify(opts)}`);
      }),
    }));
    const { deleteFlow } = await import('@portal/api/mutations');
    await deleteFlow('i1', async () => {
      order.push('delete');
    });
    expect(order).toEqual(['delete', 'off:i1:{"tellServer":false}']);
  });

  it('a failed deletion leaves the push alone', async () => {
    const off = vi.fn();
    vi.resetModules();
    vi.doMock('@portal/lib/push', () => ({ turnOffPush: off }));
    const { deleteFlow } = await import('@portal/api/mutations');
    await expect(
      deleteFlow('i1', async () => {
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    expect(off).not.toHaveBeenCalled();
  });
});
