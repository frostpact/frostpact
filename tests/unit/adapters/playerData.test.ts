import { describe, expect, it } from 'vitest';
import { minuteLimitReached, type LookupResult } from '../../../src/adapters/playerData.ts';

const unavailable = (
  reason: string,
  remainingMinute: number | null,
  remainingDay: number | null,
): LookupResult => ({
  status: 'unavailable',
  reason,
  quota: { remainingMinute, remainingDay },
});

describe('minuteLimitReached', () => {
  it.each([
    {
      name: 'a 429 with no requests left this minute',
      result: unavailable('HTTP 429', 0, 3000),
      expected: true,
    },
    { name: 'the same without the daily header', result: unavailable('HTTP 429', 0, null), expected: true },
    { name: 'a 429 with the daily quota spent', result: unavailable('HTTP 429', 0, 0), expected: false },
    { name: 'a 429 without the minute header', result: unavailable('HTTP 429', null, 3000), expected: false },
    { name: 'a server error', result: unavailable('HTTP 503', 0, 3000), expected: false },
    {
      name: 'a found player',
      result: {
        status: 'found',
        quota: { remainingMinute: 0, remainingDay: 3000 },
        player: {
          fid: '1',
          nickname: 'A',
          furnaceLevel: null,
          kid: null,
          allianceTag: null,
          allianceRank: null,
        },
      } satisfies LookupResult,
      expected: false,
    },
  ])('$name: $expected', ({ result, expected }) => {
    expect(minuteLimitReached(result)).toBe(expected);
  });
});
