import { describe, expect, it } from 'vitest';
import { coffeesFor, goalProgress, paymentCoffees, percent } from '../../../src/modules/donations/goal.ts';

describe('coffeesFor', () => {
  it('counts coffees at the Ko-fi price, at least one', () => {
    expect(coffeesFor(900, 300)).toBe(3);
    expect(coffeesFor(1000, 300)).toBe(3);
    expect(coffeesFor(1100, 300)).toBe(4);
    expect(coffeesFor(100, 300)).toBe(1);
  });
  it('has no count without a price', () => {
    expect(coffeesFor(900, null)).toBeNull();
    expect(coffeesFor(900, 0)).toBeNull();
  });
});

describe('paymentCoffees', () => {
  it('counts the coffees of a payment in the goal currency, or of any payment without a goal', () => {
    expect(paymentCoffees(900, 'EUR', { goalCurrency: 'EUR', coffeePriceCents: 300 })).toBe(3);
    expect(paymentCoffees(900, 'USD', { goalCurrency: 'EUR', coffeePriceCents: 300 })).toBeNull();
    expect(paymentCoffees(900, 'USD', { goalCurrency: null, coffeePriceCents: 300 })).toBe(3);
    expect(paymentCoffees(900, 'EUR', { goalCurrency: 'EUR', coffeePriceCents: null })).toBeNull();
  });
});

describe('goalProgress', () => {
  it('gives the share of the goal before and after the donation', () => {
    expect(goalProgress(1200, 300, 2000)).toEqual({ before: 0.45, after: 0.6 });
    expect(goalProgress(2300, 600, 2000)).toEqual({ before: 0.85, after: 1.15 });
    expect(goalProgress(300, 300, 2000)).toEqual({ before: 0, after: 0.15 });
  });
  it('rounds a share to a whole percent', () => {
    expect(percent(0.6)).toBe(60);
    expect(percent(1.154)).toBe(115);
  });
});
