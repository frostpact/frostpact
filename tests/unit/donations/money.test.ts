import { describe, expect, it } from 'vitest';
import { formatCents, toCents } from '../../../src/modules/donations/money.ts';

describe('money', () => {
  it('reads amounts with up to two decimals as cents', () => {
    expect(toCents('3.00')).toBe(300);
    expect(toCents('12.5')).toBe(1250);
    expect(toCents('7')).toBe(700);
    expect(toCents('0')).toBe(0);
    expect(toCents('1234567890.99')).toBe(123456789099);
  });
  it('writes cents with two decimals', () => {
    expect(formatCents(2000)).toBe('20.00');
    expect(formatCents(305)).toBe('3.05');
    expect(formatCents(0)).toBe('0.00');
  });
});
