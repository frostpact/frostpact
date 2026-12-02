import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@shared/api/client';
import { consumeLink } from '@portal/api/mutations';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const failure = (status: number, code: string) => json(status, { error: { code, message: code } });

function stubFetch(...answers: Response[]) {
  const fetchMock = vi.fn();
  for (const a of answers) fetchMock.mockResolvedValueOnce(a);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('consumeLink', () => {
  it('posts the code and is done on 200', async () => {
    const f = stubFetch(json(200, { ok: true }));
    await consumeLink('c'.repeat(43));
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0]![0]).toBe('/api/portal/link');
    expect(JSON.parse(f.mock.calls[0]![1].body)).toEqual({ code: 'c'.repeat(43) });
  });

  it('a 410 with a session already open (double tap) is a success', async () => {
    const f = stubFetch(failure(410, 'link_expired'), json(200, { name: 'x' }));
    await expect(consumeLink('c'.repeat(43))).resolves.toBeUndefined();
    expect(f.mock.calls[1]![0]).toBe('/api/portal/me');
  });

  it('a 410 without a session is shown as the expired link', async () => {
    stubFetch(failure(410, 'link_expired'), failure(401, 'unauthorized'));
    await expect(consumeLink('c'.repeat(43))).rejects.toMatchObject({ status: 410, code: 'link_expired' });
  });

  it('a closed portal is not hidden and /me is not read', async () => {
    const f = stubFetch(failure(403, 'portal_closed'));
    const err = await consumeLink('c'.repeat(43)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 403, code: 'portal_closed' });
    expect(f).toHaveBeenCalledTimes(1);
  });
});
