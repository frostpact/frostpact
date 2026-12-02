import { createHash } from 'node:crypto';

export const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Translations of messages are kept this long. */
export const CACHE_DAYS = 30;
/** #bot-log hears once a month when this share of the budget is spent (80%), in percent. */
export const WARN_PERCENT = 80;
/** #bot-log hears when the service has failed for longer than this (15 minutes). */
export const OUTAGE_ALERT_MS = 15 * 60_000;
/** At most one #bot-log alert an hour about a rejected configuration (key, workspace). */
export const CONFIG_ALERT_EVERY_MS = HOUR_MS;

/** What is not words: mentions, channels, custom emoji, timestamps, URLs. */
const NOT_WORDS = /<(?:@[!&]?|#)\d+>|<a?:\w+:\d+>|<t:-?\d+(?::[tTdDfFR])?>|https?:\/\/\S+/g;

/** Whether a text has words to translate: letters left once mentions, emoji, URLs and numbers are out. */
export function hasWords(text: string): boolean {
  return /\p{L}/u.test(text.replace(NOT_WORDS, ' '));
}

/** The fingerprint of a text: an edited message has another one, so its cached translation no longer counts. */
export function sourceHash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** The month of the budget: its first day, in UTC (the budget starts again on the 1st). */
export function monthOf(at: Date): string {
  return `${at.toISOString().slice(0, 7)}-01`;
}

export function cacheCutoff(now: Date): Date {
  return new Date(now.getTime() - CACHE_DAYS * DAY_MS);
}

/** Dollars in whole millionths: `ai_usage.cost_usd` keeps six decimals, so a month's spending is a whole number here. */
export function microUsd(amount: number): number {
  return Math.round(amount * 1_000_000);
}

/** The spending reached WARN_PERCENT of the budget, compared in whole millionths of a dollar, not in floating point. */
export function reachedWarnShare(spentUsd: number, budgetUsd: number): boolean {
  return microUsd(spentUsd) * 100 >= microUsd(budgetUsd) * WARN_PERCENT;
}

/** Dollars as #bot-log shows them: cents, or four decimals below a dollar (a test budget). */
export function usd(amount: number): string {
  return amount.toFixed(amount < 1 ? 4 : 2);
}
