import { describe, expect, it } from 'vitest';
import { UserFacingError } from '../../../src/core/errors.ts';
import {
  discordNickname,
  formatFurnace,
  parseFid,
  parseFurnace,
  parseNickname,
  parseState,
  retryAfter,
  reviewFlags,
  sameTag,
  wasApprovedBefore,
  type FlagSubject,
} from '../../../src/modules/members/rules.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';

const HOUR = 3_600_000;

function refused(fn: () => unknown, message: string): void {
  expect(fn).toThrow(UserFacingError);
  expect(fn).toThrow(message);
}

describe('furnace', () => {
  it('formats F levels, Fire Crystal levels and segments', () => {
    expect(formatFurnace(25)).toBe('F25');
    expect(formatFurnace(30)).toBe('F30');
    expect(formatFurnace(31)).toBe('F30 (1/5 to FC1)');
    expect(formatFurnace(35)).toBe('FC1');
    expect(formatFurnace(42)).toBe('FC2 (2/5 to FC3)');
    expect(formatFurnace(80)).toBe('FC10');
    expect(formatFurnace(null)).toBe('?');
    expect(formatFurnace(0)).toBe('?');
  });

  it('parses what a player types', () => {
    expect(parseFurnace('F25')).toBe(25);
    expect(parseFurnace('fc 5')).toBe(55);
    expect(parseFurnace(' FC10 ')).toBe(80);
    expect(parseFurnace('')).toBeNull();
    expect(parseFurnace('   ')).toBeNull();
    for (const bad of ['F31', 'F0', 'FC0', 'FC21', '25', 'abc'])
      refused(() => parseFurnace(bad), s.invalidFurnace);
  });
});

describe('form fields', () => {
  it('accepts Player IDs of 6–12 digits', () => {
    expect(parseFid(' 409449988 ')).toBe('409449988');
    expect(parseFid('123456')).toBe('123456');
    for (const bad of ['12345', '1234567890123', '12a456', '']) refused(() => parseFid(bad), s.invalidFid);
  });

  it('accepts states from 1 to 99999', () => {
    expect(parseState(' 5678 ')).toBe(5678);
    for (const bad of ['0', 'abc', '123456', '']) refused(() => parseState(bad), s.invalidState);
  });

  it('accepts nicknames of 1–32 characters', () => {
    expect(parseNickname('  Frosty  ')).toBe('Frosty');
    for (const bad of ['', '   ', 'x'.repeat(33)]) refused(() => parseNickname(bad), s.invalidNickname);
  });
});

describe('discordNickname', () => {
  it('prefixes the alliance tag', () => {
    expect(discordNickname('ELM', ' FrostyChief ')).toBe('[ELM] FrostyChief');
  });

  it('cuts to 32 characters without splitting an emoji', () => {
    expect(discordNickname('ELM', 'A'.repeat(40))).toBe(`[ELM] ${'A'.repeat(26)}`);
    // '🔥' is two UTF-16 units: it fits only when both units fit.
    expect(discordNickname('ELM', `${'A'.repeat(24)}🔥🔥`)).toBe(`[ELM] ${'A'.repeat(24)}🔥`);
    expect(discordNickname('ELM', `${'A'.repeat(25)}🔥`)).toBe(`[ELM] ${'A'.repeat(25)}`);
  });
});

describe('retryAfter', () => {
  const t0 = new Date('2026-11-15T10:00:00Z');
  it('blocks for 24 hours after a rejection', () => {
    expect(retryAfter(null, t0)).toBeNull();
    expect(retryAfter(t0, new Date(t0.getTime() + 23 * HOUR))).toEqual(new Date(t0.getTime() + 24 * HOUR));
    expect(retryAfter(t0, new Date(t0.getTime() + 24 * HOUR))).toBeNull();
  });
});

describe('reviewFlags', () => {
  const subject = (
    over: Partial<FlagSubject['account']> = {},
    previouslyApproved = false,
    portal = false,
  ): FlagSubject => ({
    allianceTag: 'ELM',
    allianceKid: 5678,
    account: { dataSource: 'whiteoutstats', kid: 5678, ingameAllianceTag: 'elm', ...over },
    previouslyApproved,
    portal,
  });

  it('has no warnings when the game data matches', () => {
    expect(reviewFlags(subject())).toEqual([]);
    expect(sameTag(' elm ', 'ELM')).toBe(true);
    expect(sameTag(null, 'ELM')).toBe(false);
  });

  it('warns about another alliance, another state, manual data and a returning member', () => {
    expect(reviewFlags(subject({ ingameAllianceTag: 'XYZ', kid: 999 }, true))).toEqual([
      s.flagOtherAlliance('XYZ'),
      s.flagOtherState(999, 5678),
      s.flagReturning,
    ]);
    expect(reviewFlags(subject({ dataSource: 'manual', kid: null, ingameAllianceTag: null }))).toEqual([
      s.flagManual,
    ]);
  });
});

describe('reviewFlags for a portal member', () => {
  const base = (portal: boolean): FlagSubject => ({
    allianceTag: 'ELM',
    allianceKid: 5678,
    account: { dataSource: 'manual', kid: null, ingameAllianceTag: null },
    previouslyApproved: true,
    portal,
  });

  it('puts the portal notice first', () => {
    expect(reviewFlags(base(true))).toEqual(['📱 Portal member (no Discord)', s.flagManual, s.flagReturning]);
    expect(reviewFlags(base(false))).toEqual([s.flagManual, s.flagReturning]);
  });
});

describe('wasApprovedBefore', () => {
  it('is a former member: approved once, or flagged so by a registration before', () => {
    const at = new Date('2026-11-01T00:00:00Z');
    expect(wasApprovedBefore(null)).toBe(false);
    expect(wasApprovedBefore({ previouslyApproved: false, approvedAt: null })).toBe(false);
    expect(wasApprovedBefore({ previouslyApproved: false, approvedAt: at })).toBe(true);
    expect(wasApprovedBefore({ previouslyApproved: true, approvedAt: null })).toBe(true);
  });
});
