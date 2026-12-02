import type { PortalLanguage } from '@portal/i18n';

/** The width of the bar of the goal, in percent: never past the ends. */
export const goalWidth = (percent: number): number => Math.min(100, Math.max(0, percent));

/** "December 2026" of "2026-12", in the language of the person. */
export function monthName(month: string, lang: PortalLanguage): string {
  const [y = 0, m = 1] = month.split('-').map(Number);
  return new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, 1)),
  );
}

export const moneyText = (amount: number, lang: PortalLanguage): string =>
  new Intl.NumberFormat(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
