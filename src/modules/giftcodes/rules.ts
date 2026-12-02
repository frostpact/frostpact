import { GIFT_CODE_PATTERN, type RedeemResult } from '../../adapters/giftCodes.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { Actor } from '../../core/permissions.ts';
import { DAY_MS } from '../structure/duration.ts';
import { MAX_ATTEMPTS } from './limits.ts';
import { giftcodesStrings as s } from './strings.ts';
import type { ClosedStatus, FinalStatus } from './types.ts';

/** The progress message is updated every this many accounts and at the end. */
export const PROGRESS_EVERY = 25;
/** 40019, too many requests for an account: everything waits a minute. */
export const TOO_FREQUENT_WAIT_MS = 60_000;
/** Server trouble (40004, HTTP 429 and 5xx, timeouts, network): 30 s, then 60 s; the 3rd time the queue pauses. */
export const RETRY_BASE_MS = 30_000;
/** An unknown answer: that account is tried again after a minute, the others go on. */
export const UNKNOWN_RETRY_MS = 60_000;
/** Random extra pause after each request, on top of GIFTCODE_DELAY_MS. */
export const JITTER_MS = 500;
/** One run of the queue job stops starting requests after this long and asks to run again. */
export const RUN_BUDGET_MS = 10_000;

export function parseCode(input: string): string {
  const code = input.trim();
  if (!GIFT_CODE_PATTERN.test(code)) throw new UserFacingError(s.invalidCode);
  return code;
}

/** New accounts get the active and completed codes first seen since then (GIFTCODE_BACKFILL_DAYS). */
export function backfillSince(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/** R4s and R5s of any alliance and Admins add codes. Pause and resume are for Admins only. */
export function canAddCodes(actor: Actor): boolean {
  return actor.isAdmin || actor.level >= 4;
}

/** What an answer means for one account; `attempts` counts this request. */
export type RowOutcome =
  /** The row is closed. `holdMs` > 0: the whole queue waits that long before the next request. */
  | { kind: 'finish'; status: FinalStatus; error: string | null; holdMs: number }
  /** The row stays pending and is tried again after `delayMs`. */
  | { kind: 'retry'; error: string; delayMs: number; holdMs: number }
  /** The game closed the code for everyone: no more requests for it. */
  | { kind: 'close_code'; status: ClosedStatus }
  /**
   * The queue stops until an Admin resumes it; the row stays pending without this request, and /giftcode resume
   * starts its attempts again from zero.
   */
  | { kind: 'pause'; reason: string };

export function rowOutcome(result: RedeemResult, attempts: number): RowOutcome {
  const finish = (status: FinalStatus, error: string | null = null): RowOutcome => ({
    kind: 'finish',
    status,
    error,
    holdMs: 0,
  });
  const retry = (error: string, delayMs: number, holdMs: number): RowOutcome =>
    attempts >= MAX_ATTEMPTS
      ? { kind: 'finish', status: 'failed', error, holdMs }
      : { kind: 'retry', error, delayMs, holdMs };
  switch (result.kind) {
    case 'success':
      return finish('success');
    case 'already_claimed':
      return finish('already_claimed');
    case 'not_eligible':
      return finish('skipped', result.reason);
    case 'wrong_state':
      return finish('failed', 'wrong state');
    case 'invalid_code':
    case 'expired':
    case 'used_up':
      return { kind: 'close_code', status: result.kind === 'invalid_code' ? 'invalid' : result.kind };
    case 'blocked':
      return { kind: 'pause', reason: s.pauseBlocked(result.reason) };
    case 'too_frequent':
      return retry('too frequent', TOO_FREQUENT_WAIT_MS, TOO_FREQUENT_WAIT_MS);
    case 'unavailable': {
      // Server trouble is about the service, not the account: at the last attempt the queue pauses, like on the
      // canary, instead of failing this account and then the next ones.
      if (attempts >= MAX_ATTEMPTS) return { kind: 'pause', reason: s.pauseUnavailable(result.reason) };
      const wait = RETRY_BASE_MS * 2 ** (attempts - 1);
      return retry(result.reason, wait, wait);
    }
    case 'unknown':
      return retry(result.detail, UNKNOWN_RETRY_MS, 0);
  }
}

/** What the answer on the canary means for a new code; `attempts` counts this check. */
export type CanaryOutcome =
  /** The code works (or exists): it goes to everyone. `status` is the canary's own row, when it has one. */
  | { kind: 'activate'; status: 'success' | 'already_claimed' | 'skipped'; error: string | null }
  | { kind: 'close'; status: ClosedStatus }
  | { kind: 'retry'; error: string; delayMs: number; holdMs: number }
  | { kind: 'pause'; reason: string };

export function canaryOutcome(
  result: RedeemResult,
  attempts: number,
  canary: { code: string; fid: string; kid: number },
): CanaryOutcome {
  const retry = (error: string, delayMs: number, holdMs: number): CanaryOutcome =>
    attempts >= MAX_ATTEMPTS
      ? { kind: 'pause', reason: s.pauseCanaryFailed(canary.code, error) }
      : { kind: 'retry', error, delayMs, holdMs };
  switch (result.kind) {
    case 'success':
    case 'already_claimed':
      return { kind: 'activate', status: result.kind, error: null };
    // A requirement of the code (furnace level, purchase) is read as "the code exists". Not verified: if it is
    // wrong, the first account that gets 40014 or 40007 closes the code.
    case 'not_eligible':
      return { kind: 'activate', status: 'skipped', error: result.reason };
    case 'invalid_code':
    case 'expired':
    case 'used_up':
      return { kind: 'close', status: result.kind === 'invalid_code' ? 'invalid' : result.kind };
    case 'wrong_state':
      return { kind: 'pause', reason: s.pauseCanaryState(canary.fid, canary.kid) };
    case 'blocked':
      return { kind: 'pause', reason: s.pauseBlocked(result.reason) };
    case 'too_frequent':
      return retry('too frequent', TOO_FREQUENT_WAIT_MS, TOO_FREQUENT_WAIT_MS);
    case 'unavailable': {
      const wait = RETRY_BASE_MS * 2 ** (attempts - 1);
      return retry(result.reason, wait, wait);
    }
    case 'unknown':
      return retry(result.detail, UNKNOWN_RETRY_MS, 0);
  }
}

/**
 * Unknown answers in a row: an unknown answer adds one, server and network trouble and a block leave
 * the count as it is, any answer the bot understands resets it.
 */
export function streakAfter(result: RedeemResult, streak: number): number {
  if (result.kind === 'unknown') return streak + 1;
  if (result.kind === 'unavailable' || result.kind === 'blocked') return streak;
  return 0;
}
