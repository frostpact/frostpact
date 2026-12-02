import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { WhiteoutSurvivalDevSource } from '../../../src/adapters/codesource.ts';

// The shape of GET https://whiteoutsurvival.dev/api/gift-codes as read on 2026-11-16; the codes are made up.
const fixture = JSON.parse(readFileSync('tests/fixtures/whiteoutsurvival-dev-gift-codes.json', 'utf8')) as {
  codes: Record<string, unknown>[];
};
const USER_AGENT =
  'Frostpact/test (+https://github.com/frostpact/frostpact; alliance gift code feed; every 20 minutes)';

function source(answer: () => Promise<Response>) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => answer());
  return {
    fetch,
    codes: new WhiteoutSurvivalDevSource({
      userAgent: USER_AGENT,
      fetch: fetch as unknown as typeof globalThis.fetch,
    }),
  };
}

const json =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('WhiteoutSurvivalDevSource', () => {
  it('lists the active codes once each, trimmed, without anything that is not a code', async () => {
    const { fetch, codes } = source(json(fixture));
    expect(await codes.activeCodes()).toEqual({ status: 'ok', codes: ['WOSNOV16', 'Frost2026'] });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe('https://whiteoutsurvival.dev/api/gift-codes');
    expect(init?.headers).toEqual({ Accept: 'application/json', 'User-Agent': USER_AGENT });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('falls back to the status when isActive is missing', async () => {
    const body = {
      codes: [
        { code: 'ACTIVE1', status: 'Active' },
        { code: 'GONE1', status: 'expired' },
      ],
    };
    expect(await source(json(body)).codes.activeCodes()).toEqual({ status: 'ok', codes: ['ACTIVE1'] });
  });

  it('waits up to 30 seconds for the list: the site answered in about 15 s on 2026-11-24', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await source(json(fixture)).codes.activeCodes();
    expect(timeout).toHaveBeenCalledWith(30_000);
    timeout.mockRestore();
  });

  it('reports errors, timeouts and unexpected answers as unavailable', async () => {
    expect(await source(json({}, 503)).codes.activeCodes()).toEqual({
      status: 'unavailable',
      reason: 'HTTP 503',
    });
    expect(await source(json({ codes: 'none' })).codes.activeCodes()).toEqual({
      status: 'unavailable',
      reason: 'unexpected answer',
    });
    expect(await source(async () => new Response('<html>', { status: 200 })).codes.activeCodes()).toEqual({
      status: 'unavailable',
      reason: 'invalid JSON',
    });
    const timeout = source(async () => {
      throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    });
    expect(await timeout.codes.activeCodes()).toEqual({ status: 'unavailable', reason: 'timeout' });
    const offline = source(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await offline.codes.activeCodes()).toEqual({ status: 'unavailable', reason: 'network error' });
  });
});
