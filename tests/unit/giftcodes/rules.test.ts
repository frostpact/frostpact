import { describe, expect, it } from 'vitest';
import type { RedeemResult } from '../../../src/adapters/giftCodes.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import {
  backfillSince,
  canAddCodes,
  canaryOutcome,
  parseCode,
  rowOutcome,
  streakAfter,
} from '../../../src/modules/giftcodes/rules.ts';
import { giftcodesStrings as s } from '../../../src/modules/giftcodes/strings.ts';
import { testIdentity } from '../../helpers/people.ts';

const actor = (level: Actor['level'], isAdmin = false): Actor => ({
  identityId: testIdentity('u'),
  discordUserId: 'u',
  isAdmin,
  isModerator: false,
  allianceId: level > 0 ? 1 : null,
  level,
});

describe('gift code rules', () => {
  it('accepts codes of 3–32 letters and digits, trimmed, and nothing else', () => {
    expect(parseCode(' VAX5g254j ')).toBe('VAX5g254j');
    for (const bad of ['', 'ab', 'a'.repeat(33), 'ELM 2026', 'ELM-2026', '<@everyone>', 'códe1']) {
      expect(() => parseCode(bad)).toThrow(s.invalidCode);
    }
  });

  it('gives new accounts the codes of the last GIFTCODE_BACKFILL_DAYS days', () => {
    expect(backfillSince(new Date('2026-12-15T10:00:00Z'), 14)).toEqual(new Date('2026-12-01T10:00:00Z'));
  });

  it('lets R4s, R5s and Admins add codes', () => {
    expect(canAddCodes(actor(1))).toBe(false);
    expect(canAddCodes(actor(0))).toBe(false);
    expect(canAddCodes(actor(4))).toBe(true);
    expect(canAddCodes(actor(5))).toBe(true);
    expect(canAddCodes(actor(0, true))).toBe(true);
  });

  it('closes a row on the answers about the account', () => {
    expect(rowOutcome({ kind: 'success' }, 1)).toEqual({
      kind: 'finish',
      status: 'success',
      error: null,
      holdMs: 0,
    });
    expect(rowOutcome({ kind: 'already_claimed' }, 2)).toEqual({
      kind: 'finish',
      status: 'already_claimed',
      error: null,
      holdMs: 0,
    });
    expect(rowOutcome({ kind: 'not_eligible', reason: 'furnace level too low' }, 1)).toEqual({
      kind: 'finish',
      status: 'skipped',
      error: 'furnace level too low',
      holdMs: 0,
    });
    // 40020: the state is wrong, trying again would not help.
    expect(rowOutcome({ kind: 'wrong_state' }, 1)).toEqual({
      kind: 'finish',
      status: 'failed',
      error: 'wrong state',
      holdMs: 0,
    });
  });

  it('closes the code on the answers about the code', () => {
    expect(rowOutcome({ kind: 'invalid_code' }, 1)).toEqual({ kind: 'close_code', status: 'invalid' });
    expect(rowOutcome({ kind: 'expired' }, 1)).toEqual({ kind: 'close_code', status: 'expired' });
    expect(rowOutcome({ kind: 'used_up' }, 1)).toEqual({ kind: 'close_code', status: 'used_up' });
  });

  it('tries an account at most 3 times, holding the whole queue on rate limits and server trouble', () => {
    expect(rowOutcome({ kind: 'too_frequent' }, 1)).toEqual({
      kind: 'retry',
      error: 'too frequent',
      delayMs: 60_000,
      holdMs: 60_000,
    });
    expect(rowOutcome({ kind: 'too_frequent' }, 3)).toEqual({
      kind: 'finish',
      status: 'failed',
      error: 'too frequent',
      holdMs: 60_000,
    });
    const busy: RedeemResult = { kind: 'unavailable', reason: 'HTTP 503' };
    expect(rowOutcome(busy, 1)).toEqual({
      kind: 'retry',
      error: 'HTTP 503',
      delayMs: 30_000,
      holdMs: 30_000,
    });
    expect(rowOutcome(busy, 2)).toEqual({
      kind: 'retry',
      error: 'HTTP 503',
      delayMs: 60_000,
      holdMs: 60_000,
    });
    // An unknown answer may be about this account only: the others go on.
    const odd: RedeemResult = { kind: 'unknown', detail: 'err_code 40099: NEW.' };
    expect(rowOutcome(odd, 1)).toEqual({
      kind: 'retry',
      error: 'err_code 40099: NEW.',
      delayMs: 60_000,
      holdMs: 0,
    });
    expect(rowOutcome(odd, 3)).toEqual({
      kind: 'finish',
      status: 'failed',
      error: 'err_code 40099: NEW.',
      holdMs: 0,
    });
  });

  it('pauses the queue when the page refuses the bot or asks for a check', () => {
    expect(rowOutcome({ kind: 'blocked', reason: 'HTTP 403' }, 1)).toEqual({
      kind: 'pause',
      reason: s.pauseBlocked('HTTP 403'),
    });
  });

  it('pauses the queue instead of failing the account when the service is unavailable at the 3rd attempt', () => {
    for (const reason of ['HTTP 503', 'HTTP 429', 'timeout', 'network error', 'timeout, retry (40004)']) {
      expect(rowOutcome({ kind: 'unavailable', reason }, 3)).toEqual({
        kind: 'pause',
        reason: s.pauseUnavailable(reason),
      });
    }
    expect(s.pauseUnavailable('HTTP 503')).toBe(
      'the gift code service was unavailable at the 3rd attempt for an account (HTTP 503); resume with /giftcode resume when it is back',
    );
  });

  it('reads the canary: the code goes to everyone, closes, waits or pauses the queue', () => {
    const canary = { code: 'ELM2026', fid: '409449988', kid: 5678 };
    expect(canaryOutcome({ kind: 'success' }, 1, canary)).toEqual({
      kind: 'activate',
      status: 'success',
      error: null,
    });
    expect(canaryOutcome({ kind: 'already_claimed' }, 1, canary)).toMatchObject({
      kind: 'activate',
      status: 'already_claimed',
    });
    expect(canaryOutcome({ kind: 'not_eligible', reason: 'needs a purchase' }, 1, canary)).toEqual({
      kind: 'activate',
      status: 'skipped',
      error: 'needs a purchase',
    });
    expect(canaryOutcome({ kind: 'invalid_code' }, 1, canary)).toEqual({ kind: 'close', status: 'invalid' });
    expect(canaryOutcome({ kind: 'expired' }, 1, canary)).toEqual({ kind: 'close', status: 'expired' });
    expect(canaryOutcome({ kind: 'used_up' }, 1, canary)).toEqual({ kind: 'close', status: 'used_up' });
    // The canary's state is the bot's mistake, not the code's.
    expect(canaryOutcome({ kind: 'wrong_state' }, 1, canary)).toEqual({
      kind: 'pause',
      reason: s.pauseCanaryState('409449988', 5678),
    });
    expect(canaryOutcome({ kind: 'blocked', reason: 'HTTP 403' }, 1, canary)).toEqual({
      kind: 'pause',
      reason: s.pauseBlocked('HTTP 403'),
    });
    expect(canaryOutcome({ kind: 'unavailable', reason: 'timeout' }, 2, canary)).toEqual({
      kind: 'retry',
      error: 'timeout',
      delayMs: 60_000,
      holdMs: 60_000,
    });
    expect(canaryOutcome({ kind: 'unavailable', reason: 'timeout' }, 3, canary)).toEqual({
      kind: 'pause',
      reason: s.pauseCanaryFailed('ELM2026', 'timeout'),
    });
  });

  it('counts unknown answers in a row: network trouble keeps the count, known answers reset it', () => {
    expect(streakAfter({ kind: 'unknown', detail: 'x' }, 4)).toBe(5);
    expect(streakAfter({ kind: 'unavailable', reason: 'HTTP 502' }, 4)).toBe(4);
    expect(streakAfter({ kind: 'blocked', reason: 'HTTP 403' }, 4)).toBe(4);
    expect(streakAfter({ kind: 'already_claimed' }, 4)).toBe(0);
    expect(streakAfter({ kind: 'too_frequent' }, 4)).toBe(0);
  });
});
