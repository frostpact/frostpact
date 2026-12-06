import { createHash } from 'node:crypto';

export { monthOf } from '../../core/ai/ledger.ts';

export const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Translations of messages are kept this long. */
export const CACHE_DAYS = 30;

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

export function cacheCutoff(now: Date): Date {
  return new Date(now.getTime() - CACHE_DAYS * DAY_MS);
}

export {
  CONFIG_ALERT_EVERY_MS,
  microUsd,
  OUTAGE_ALERT_MS,
  reachedWarnShare,
  usd,
  WARN_PERCENT,
} from '../../core/ai/alerts.ts';
