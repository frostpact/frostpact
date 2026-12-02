export interface GoalProgress {
  /** Share of the monthly goal before the donation (1 = 100%). */
  before: number;
  after: number;
}

/** Coffees at the Ko-fi price, at least one; null without a price. */
export function coffeesFor(amountCents: number, coffeePriceCents: number | null): number | null {
  if (coffeePriceCents === null || coffeePriceCents <= 0) return null;
  return Math.max(1, Math.round(amountCents / coffeePriceCents));
}

/**
 * The coffees of one payment: only in the goal currency (or without a goal), at the Ko-fi price. The announcement
 * in #supporters and the Donations page of the panel count them the same way.
 */
export function paymentCoffees(
  amountCents: number,
  currency: string,
  settings: { goalCurrency: string | null; coffeePriceCents: number | null },
): number | null {
  if (settings.goalCurrency !== null && settings.goalCurrency !== currency) return null;
  return coffeesFor(amountCents, settings.coffeePriceCents);
}

/** `afterCents`: the month total with this donation; the share before leaves it out. */
export function goalProgress(afterCents: number, amountCents: number, goalCents: number): GoalProgress {
  return { before: Math.max(0, afterCents - amountCents) / goalCents, after: afterCents / goalCents };
}

export function percent(fraction: number): number {
  return Math.round(fraction * 100);
}
