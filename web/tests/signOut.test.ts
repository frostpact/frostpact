import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { SIGN_OUT_FAILED, signOutOptions } from '@admin/api/mutations';
import { useToasts } from '@shared/lib/toasts';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Sign out as the buttons do it, on a cache that holds the staff member's data. */
async function signOut(answer: () => Promise<Response>, platformUrl: string | null = null) {
  const fetchMock = vi.fn(answer);
  vi.stubGlobal('fetch', fetchMock);
  const client = new QueryClient();
  client.setQueryData(['me'], { discordName: 'Dax' });
  const go = vi.fn();
  const observer = new MutationObserver(client, signOutOptions(client, go, platformUrl));
  await observer.mutate({}).catch(() => undefined);
  return { client, go, fetchMock };
}

beforeEach(() => useToasts.setState({ toasts: [] }));
afterEach(() => vi.unstubAllGlobals());

describe('Sign out', () => {
  it('clears the cache and goes to Sign in once the server ended the session', async () => {
    const { client, go } = await signOut(async () => new Response(null, { status: 204 }));
    expect(go).toHaveBeenCalledWith('/admin/login');
    expect(client.getQueryData(['me'])).toBeUndefined();
    expect(useToasts.getState().toasts).toEqual([]);
  });

  it('goes to the platform without calling the panel when the page carries its address', async () => {
    const { client, go, fetchMock } = await signOut(
      async () => new Response(null, { status: 404 }),
      'https://example.org/auth/sign-out',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(go).toHaveBeenCalledWith('https://example.org/auth/sign-out');
    expect(client.getQueryData(['me'])).toBeUndefined();
    expect(useToasts.getState().toasts).toEqual([]);
  });

  it.each([
    [
      '403 csrf',
      async () =>
        json(403, {
          error: { code: 'csrf', message: 'This request was refused. Reload the page and try again.' },
        }),
    ],
    ['502 of Cloudflare', async () => new Response('<html>502 Bad Gateway</html>', { status: 502 })],
    [
      'a network error',
      async (): Promise<Response> => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('stays on the page with an error toast after %s', async (_name, answer) => {
    const { client, go } = await signOut(answer);
    expect(go).not.toHaveBeenCalled();
    expect(client.getQueryData(['me'])).toEqual({ discordName: 'Dax' });
    expect(useToasts.getState().toasts).toEqual([
      expect.objectContaining({ kind: 'error', title: SIGN_OUT_FAILED }),
    ]);
    expect(SIGN_OUT_FAILED).toBe('Could not sign out. Try again.');
  });
});
