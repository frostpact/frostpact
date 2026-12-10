import { afterEach, describe, expect, it, vi } from 'vitest';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { logoutOptions } from '@portal/api/mutations';

/** Sign out of the portal as its button does it, on a cache that holds the person's data. */
async function signOut(answer: Response, platformSignOut: string | null = null) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => answer);
  vi.stubGlobal('fetch', fetchMock);
  const client = new QueryClient();
  client.setQueryData(['portal', 'me'], { nickname: 'Ana' });
  const go = vi.fn();
  const observer = new MutationObserver(client, logoutOptions(client, go, platformSignOut));
  await observer.mutate().catch(() => undefined);
  return { client, go, fetchMock };
}

afterEach(() => vi.unstubAllGlobals());

describe('Sign out of the portal', () => {
  it('ends the session of the portal, then opens Sign in', async () => {
    const { client, go, fetchMock } = await signOut(new Response(null, { status: 204 }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/portal/logout');
    expect(go).toHaveBeenCalledWith('/portal/signin');
    expect(client.getQueryData(['portal', 'me'])).toBeUndefined();
  });

  it('with a hosting platform, ends the session of the portal first, then goes to the platform', async () => {
    const { client, go, fetchMock } = await signOut(
      new Response(null, { status: 204 }),
      'https://platform.example.org/auth/sign-out',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/portal/logout');
    expect(go).toHaveBeenCalledWith('https://platform.example.org/auth/sign-out');
    expect(client.getQueryData(['portal', 'me'])).toBeUndefined();
  });

  it('stays on the page when the portal could not end the session', async () => {
    const { client, go } = await signOut(
      new Response(JSON.stringify({ error: { code: 'csrf', message: 'Refused.' } }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
      'https://platform.example.org/auth/sign-out',
    );
    expect(go).not.toHaveBeenCalled();
    expect(client.getQueryData(['portal', 'me'])).toEqual({ nickname: 'Ana' });
  });
});
