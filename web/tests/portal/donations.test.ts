import { describe, expect, it } from 'vitest';
import { goalWidth, moneyText, monthName } from '@portal/lib/donations';

describe('goalWidth', () => {
  it('never goes past the ends of the bar', () => {
    expect(goalWidth(150)).toBe(100);
    expect(goalWidth(-3)).toBe(0);
    expect(goalWidth(18)).toBe(18);
  });
});

describe('monthName', () => {
  it('writes the month in the language of the person', () => {
    expect(monthName('2026-12', 'en')).toBe('December 2026');
    const ru = new Intl.DateTimeFormat('ru', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2026, 11, 1)),
    );
    expect(monthName('2026-12', 'ru')).toBe(ru);
    expect(monthName('2026-12', 'ru')).toBe('декабрь 2026 г.');
  });
});

describe('moneyText', () => {
  it('always shows two decimals', () => {
    expect(moneyText(9, 'en')).toBe('9.00');
  });
});
