import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { WhiteoutStatsProvider } from '../../../src/adapters/whiteoutstats.ts';

const fixture = JSON.parse(readFileSync('tests/fixtures/whiteoutstats-player.json', 'utf8')) as {
  player: Record<string, unknown>;
};
const headers = {
  'content-type': 'application/json',
  'x-ratelimit-remaining-minute': '59',
  'x-ratelimit-remaining-day': '4321',
};
const quota = { remainingMinute: 59, remainingDay: 4321 };

function provider(answer: () => Promise<Response>) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => answer());
  const wos = new WhiteoutStatsProvider({
    apiKey: 'wos_test',
    userAgent: 'Frostpact/test (+https://github.com/frostpact/frostpact; alliance member lookup)',
    fetch: fetch as unknown as typeof globalThis.fetch,
  });
  return { fetch, wos };
}

const json =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status, headers });

describe('WhiteoutStatsProvider', () => {
  it('maps a found player and reads the quota headers', async () => {
    const { fetch, wos } = provider(json(fixture));
    expect(await wos.lookup('123456789')).toEqual({
      status: 'found',
      player: {
        fid: '123456789',
        nickname: 'FrostyChief',
        furnaceLevel: 80,
        kid: 5678,
        allianceTag: 'ELM',
        allianceRank: 'R3',
      },
      quota,
    });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe('https://api.whiteoutstats.com/v1/players/123456789?include=base');
    expect((init?.headers as Record<string, string>)['X-Api-Key']).toBe('wos_test');
    expect((init?.headers as Record<string, string>)['User-Agent']).toBe(
      'Frostpact/test (+https://github.com/frostpact/frostpact; alliance member lookup)',
    );
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('reports an unknown Player ID as not found', async () => {
    const { wos } = provider(json({ ok: false, error: 'not found' }, 404));
    expect(await wos.lookup('999999999')).toEqual({ status: 'not_found', quota });
  });

  it('reports rate limits and server errors as unavailable', async () => {
    expect(await provider(json({}, 429)).wos.lookup('123456789')).toEqual({
      status: 'unavailable',
      reason: 'HTTP 429',
      quota,
    });
    expect(await provider(json({}, 503)).wos.lookup('123456789')).toMatchObject({
      status: 'unavailable',
      reason: 'HTTP 503',
    });
  });

  it('reports a timeout or a network error as unavailable', async () => {
    const timeout = provider(async () => {
      throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    });
    expect(await timeout.wos.lookup('123456789')).toEqual({
      status: 'unavailable',
      reason: 'timeout',
      quota: { remainingMinute: null, remainingDay: null },
    });
    const offline = provider(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await offline.wos.lookup('123456789')).toMatchObject({
      status: 'unavailable',
      reason: 'network error',
    });
  });

  it('rejects a nickname made only of spaces', async () => {
    const body = { ...fixture, player: { ...fixture.player, nick_name: '   ' } };
    expect(await provider(json(body)).wos.lookup('123456789')).toMatchObject({
      status: 'unavailable',
      reason: 'unexpected response',
    });
  });

  it('reports an unexpected body as unavailable', async () => {
    expect(await provider(json({ ok: false })).wos.lookup('123456789')).toMatchObject({
      status: 'unavailable',
      reason: 'unexpected response',
    });
    const notJson = provider(async () => new Response('<html>', { status: 200, headers }));
    expect(await notJson.wos.lookup('123456789')).toMatchObject({
      status: 'unavailable',
      reason: 'invalid JSON',
    });
  });

  it('accepts a player without an alliance', async () => {
    const { wos } = provider(json({ ...fixture, player: { ...fixture.player, alliance: null } }));
    expect(await wos.lookup('123456789')).toMatchObject({
      status: 'found',
      player: { allianceTag: null, allianceRank: null },
    });
  });
});
