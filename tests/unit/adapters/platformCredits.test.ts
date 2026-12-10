import { describe, expect, it, vi } from 'vitest';
import { createPlatformCredits } from '../../../src/adapters/platformCredits.ts';

const TOKEN = 'tok_secret_value_123';
const spends = [{ id: 'a1', action: 'writing' as const, credits: 1, at: new Date('2026-12-10T10:00:00Z') }];

function client(answer: () => Promise<Response>) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => answer());
  const c = createPlatformCredits({
    url: 'https://platform.example.org/',
    token: TOKEN,
    gitSha: 'abcdef1234567',
    fetch: fetch as unknown as typeof globalThis.fetch,
  });
  return { fetch, c };
}
const json =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status });

describe('createPlatformCredits', () => {
  it('posts the spends with the bearer, refusing redirects', async () => {
    const { fetch, c } = client(json({ accepted: ['a1'], balance: 7 }));
    expect(await c.sync(spends)).toEqual({ status: 'ok', accepted: ['a1'], balance: 7 });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://platform.example.org/api/instance/credits');
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const h = init?.headers as Record<string, string>;
    expect(h.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(h['Content-Type']).toBe('application/json');
    expect(h['User-Agent']).toMatch(/^Frostpact\/abcdef1 /);
    expect(JSON.parse(String(init?.body))).toEqual({
      spends: [{ id: 'a1', action: 'writing', credits: 1, at: '2026-12-10T10:00:00.000Z' }],
    });
  });

  it('accepts an empty list (a read of the balance)', async () => {
    const { fetch, c } = client(json({ accepted: [], balance: 0 }));
    expect(await c.sync([])).toEqual({ status: 'ok', accepted: [], balance: 0 });
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({ spends: [] });
  });

  it.each([
    { accepted: [], balance: -1 },
    { accepted: [] },
    { balance: 3 },
    { accepted: [], balance: 1.5 },
    { accepted: [], balance: 2_147_483_648 },
    { accepted: [1], balance: 1 },
    { accepted: Array.from({ length: 101 }, (_, i) => String(i)), balance: 1 },
  ])('treats %j as an invalid response', async (body) => {
    const { c } = client(json(body));
    expect(await c.sync([])).toEqual({ status: 'unavailable', reason: 'invalid response' });
  });

  it('accepts the largest balance of an int4', async () => {
    const { c } = client(json({ accepted: [], balance: 2_147_483_647 }));
    expect(await c.sync([])).toEqual({ status: 'ok', accepted: [], balance: 2_147_483_647 });
  });

  it('refuses a body whose Content-Length is over 64 KB without reading it', async () => {
    const { c } = client(
      async () =>
        new Response(JSON.stringify({ accepted: [], balance: 1 }), {
          status: 200,
          headers: { 'Content-Length': String(64 * 1024 + 1) },
        }),
    );
    expect(await c.sync([])).toEqual({ status: 'unavailable', reason: 'invalid response' });
  });

  it('stops reading a stream that goes over 64 KB and cancels it', async () => {
    let cancelled = false;
    const chunk = new TextEncoder().encode(' '.repeat(16 * 1024));
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const { c } = client(async () => new Response(body, { status: 200 }));
    expect(await c.sync([])).toEqual({ status: 'unavailable', reason: 'invalid response' });
    expect(cancelled).toBe(true);
  });

  it('treats a body that is not JSON as an invalid response', async () => {
    const { c } = client(async () => new Response('<html>', { status: 200 }));
    expect(await c.sync([])).toEqual({ status: 'unavailable', reason: 'invalid response' });
  });

  it.each([401, 500])('reports HTTP %i', async (status) => {
    const { c } = client(json({ error: 'x' }, status));
    expect(await c.sync([])).toEqual({ status: 'unavailable', reason: `HTTP ${status}` });
  });

  it('reports a network error without the token', async () => {
    const { c } = client(async () => {
      throw new Error(`connect failed for Bearer ${TOKEN}`);
    });
    const r = await c.sync([]);
    expect(r).toEqual({ status: 'unavailable', reason: 'network error' });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it('reports a timeout', async () => {
    const fetch = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const c = createPlatformCredits({
      url: 'https://platform.example.org',
      token: TOKEN,
      gitSha: 'abc',
      fetch: fetch as unknown as typeof globalThis.fetch,
      timeoutMs: 20,
    });
    expect(await c.sync([])).toEqual({ status: 'unavailable', reason: 'timeout' });
  });
});
