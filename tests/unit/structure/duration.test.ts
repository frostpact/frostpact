import { describe, expect, it } from 'vitest';
import { UserFacingError } from '../../../src/core/errors.ts';
import {
  DAY_MS,
  extendExpiry,
  HOUR_MS,
  parseDuration,
  warningAt,
} from '../../../src/modules/structure/duration.ts';

const now = new Date('2026-11-15T10:00:00Z');

describe('parseDuration', () => {
  it('reads hours and days', () => {
    expect(parseDuration('12h')).toBe(12 * HOUR_MS);
    expect(parseDuration(' 3D ')).toBe(3 * DAY_MS);
  });
  it.each(['0h', '31d', 'abc', '2w', ''])('rejects %s', (input) => {
    expect(() => parseDuration(input)).toThrow(UserFacingError);
  });
});

describe('warningAt', () => {
  it('warns 24h before long expiries and halfway through short ones', () => {
    expect(warningAt(now, new Date(now.getTime() + 3 * DAY_MS)).toISOString()).toBe(
      '2026-11-17T10:00:00.000Z',
    );
    expect(warningAt(now, new Date(now.getTime() + HOUR_MS)).toISOString()).toBe('2026-11-15T10:30:00.000Z');
  });
});

describe('extendExpiry', () => {
  it('adds days but never beyond 30 days from now', () => {
    expect(extendExpiry(new Date(now.getTime() + DAY_MS), 3, now).getTime()).toBe(now.getTime() + 4 * DAY_MS);
    expect(extendExpiry(new Date(now.getTime() + 29 * DAY_MS), 7, now).getTime()).toBe(
      now.getTime() + 30 * DAY_MS,
    );
  });
});
