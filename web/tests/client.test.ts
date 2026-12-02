import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  apiFetch,
  apiUpload,
  ApiError,
  configureClient,
  NETWORK_MESSAGE,
  setSignedOutHandler,
} from '@shared/api/client';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
afterEach(() => {
  vi.unstubAllGlobals();
  setSignedOutHandler(() => {});
  configureClient({ csrfHeader: 'X-Admin' });
});

describe('apiFetch', () => {
  it('reads with the cookies of the same origin and no CSRF header', async () => {
    const fetch = vi.fn(async () => json(200, { ok: true }));
    vi.stubGlobal('fetch', fetch);
    expect(await apiFetch('/api/admin/me')).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledWith('/api/admin/me', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      body: undefined,
      credentials: 'same-origin',
      signal: undefined,
    });
  });

  it('sends a change as JSON with X-Admin: 1', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    expect(await apiFetch('/auth/logout', { method: 'POST', body: { everywhere: true } })).toBeUndefined();
    expect(fetch).toHaveBeenCalledWith(
      '/auth/logout',
      expect.objectContaining({
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Admin': '1' },
        body: '{"everywhere":true}',
      }),
    );
  });

  it('turns an error answer into an ApiError with the code, the fields and the ref', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(400, {
          error: {
            code: 'invalid',
            message: 'Check the highlighted fields.',
            fields: { alliance: 'Not a valid id.' },
          },
        }),
      ),
    );
    const err = await apiFetch('/api/admin/overview?alliance=x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 400,
      code: 'invalid',
      message: 'Check the highlighted fields.',
      fields: { alliance: 'Not a valid id.' },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(500, {
          error: { code: 'error', message: 'Something went wrong (ref: abc123).', ref: 'abc123' },
        }),
      ),
    );
    expect(await apiFetch('/api/admin/me').catch((e: unknown) => e)).toMatchObject({
      status: 500,
      code: 'error',
      ref: 'abc123',
    });
  });

  it('calls the signed-out handler on a 401', async () => {
    const signedOut = vi.fn();
    setSignedOutHandler(signedOut);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(401, { error: { code: 'signed_out', message: 'Your session has ended. Sign in again.' } }),
      ),
    );
    await expect(apiFetch('/api/admin/me')).rejects.toMatchObject({ status: 401, code: 'signed_out' });
    expect(signedOut).toHaveBeenCalledOnce();
  });

  it('says the panel cannot be reached when the network fails or Cloudflare answers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    await expect(apiFetch('/api/admin/me')).rejects.toMatchObject({
      status: 0,
      code: 'network',
      message: NETWORK_MESSAGE,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>502 Bad Gateway</html>', { status: 502 })),
    );
    await expect(apiFetch('/api/admin/me')).rejects.toMatchObject({ status: 502, code: 'network' });
  });

  it('sends the CSRF header that configureClient sets, and not the default one', async () => {
    configureClient({ csrfHeader: 'X-Portal' });
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    await apiFetch('/api/portal/logout', { method: 'POST' });
    expect(fetch).toHaveBeenCalledWith(
      '/api/portal/logout',
      expect.objectContaining({
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Portal': '1' },
      }),
    );
  });

  it('keeps the key and the params of a service error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(422, {
          error: { code: 'rejected', message: 'x', key: 'register.fidTaken', params: { max: 3 } },
        }),
      ),
    );
    const err = await apiFetch('/api/portal/register').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 422,
      code: 'rejected',
      key: 'register.fidTaken',
      params: { max: 3 },
    });
  });
});

describe('apiUpload', () => {
  it('posts the form with the CSRF header and no Content-Type', async () => {
    configureClient({ csrfHeader: 'X-Portal' });
    const fetch = vi.fn(async () => json(201, { upload: { id: '1' } }));
    vi.stubGlobal('fetch', fetch);
    const form = new FormData();
    form.append('channelId', '31');
    expect(await apiUpload('/api/portal/uploads', form)).toEqual({ upload: { id: '1' } });
    expect(fetch).toHaveBeenCalledWith('/api/portal/uploads', {
      method: 'POST',
      headers: { Accept: 'application/json', 'X-Portal': '1' },
      body: form,
      credentials: 'same-origin',
      signal: undefined,
    });
  });

  it('turns an error with a key into an ApiError, like apiFetch', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(422, { error: { code: 'rejected', message: 'x', key: 'upload.tooBig', params: { max: 8 } } }),
      ),
    );
    const err = await apiUpload('/api/portal/uploads', new FormData()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 422, key: 'upload.tooBig', params: { max: 8 } });
  });

  it('calls the signed-out handler on a 401 and says network when the call fails', async () => {
    const handler = vi.fn();
    setSignedOutHandler(handler);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(401, { error: { code: 'signed_out', message: 'x' } })),
    );
    await expect(apiUpload('/api/portal/uploads', new FormData())).rejects.toMatchObject({ status: 401 });
    expect(handler).toHaveBeenCalledOnce();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('offline'))),
    );
    await expect(apiUpload('/api/portal/uploads', new FormData())).rejects.toMatchObject({ code: 'network' });
  });
});
