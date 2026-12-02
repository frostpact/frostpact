import { describe, expect, it } from 'vitest';
import {
  cacheCutoff,
  hasWords,
  microUsd,
  monthOf,
  reachedWarnShare,
  sourceHash,
  usd,
} from '../../../src/modules/translate/rules.ts';

describe('hasWords', () => {
  it('finds words in any script', () => {
    for (const text of ['Hola', 'rally 20:00', 'Привет', '集合', 'مرحبا', 'ok 👍'])
      expect(hasWords(text), text).toBe(true);
  });

  it('finds nothing in mentions, emoji, URLs, timestamps and numbers alone', () => {
    for (const text of [
      '',
      '   ',
      '<@123456789012345678> <@!1> <@&2> <#3>',
      '<:wos_bear:123> <a:fire:456> 👍🔥',
      'https://example.com/path?x=1',
      '<t:1700000000:R> 20:00 1234',
    ]) {
      expect(hasWords(text), text).toBe(false);
    }
  });
});

describe('rules', () => {
  it('fingerprints the text, so an edited message is translated again', () => {
    expect(sourceHash('Hola')).toBe(sourceHash('Hola'));
    expect(sourceHash('Hola')).not.toBe(sourceHash('Hola!'));
    expect(sourceHash('Hola')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('counts the budget by calendar month in UTC', () => {
    expect(monthOf(new Date('2026-12-31T23:59:59Z'))).toBe('2026-12-01');
    expect(monthOf(new Date('2027-01-01T00:00:00Z'))).toBe('2027-01-01');
  });

  it('keeps translations 30 days', () => {
    expect(cacheCutoff(new Date('2026-12-31T10:00:00Z')).toISOString()).toBe('2026-12-01T10:00:00.000Z');
  });

  it('compares the spending with 80% of the budget in whole millionths of a dollar', () => {
    // In floating point 0.8 × 3 is 2.4000000000000004: $2.40 of $3 is 80% all the same.
    expect(0.8 * 3).toBeGreaterThan(2.4);
    expect(reachedWarnShare(2.4, 3)).toBe(true);
    expect(reachedWarnShare(2.399999, 3)).toBe(false);
    expect(reachedWarnShare(0.0008, 0.001)).toBe(true);
    expect(reachedWarnShare(0.000799, 0.001)).toBe(false);
    expect(microUsd(0.000123)).toBe(123);
    expect(microUsd(20)).toBe(20_000_000);
  });

  it('shows dollars with two decimals, four below a dollar', () => {
    expect(usd(16.004)).toBe('16.00');
    expect(usd(20)).toBe('20.00');
    expect(usd(0.0009)).toBe('0.0009');
  });
});
