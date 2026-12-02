import { describe, expect, it } from 'vitest';
import {
  noStateDm,
  postedMessage,
  profileField,
  progressMessage,
  rejectedMessage,
  totalOf,
  wrongStateDm,
} from '../../../src/modules/giftcodes/render.ts';
import { giftcodesStrings as s } from '../../../src/modules/giftcodes/strings.ts';
import type { RedemptionCounts } from '../../../src/modules/giftcodes/types.ts';

const counts = (over: Partial<RedemptionCounts> = {}): RedemptionCounts => ({
  pending: 0,
  success: 0,
  already_claimed: 0,
  failed: 0,
  skipped: 0,
  ...over,
});

describe('gift code messages', () => {
  it('shows the progress of a code, with the credit for codes from whiteoutsurvival.dev', () => {
    const now = counts({ pending: 20, success: 3, already_claimed: 1, failed: 1 });
    expect(totalOf(now)).toBe(25);
    expect(progressMessage({ code: 'ELM2026', status: 'active', source: 'manual' }, now)).toEqual({
      content:
        '🎁 **ELM2026**: redeeming for 25 account(s)…\n✅ 3 redeemed · ⏭️ 1 already claimed · ❌ 1 failed · ➖ 0 skipped',
      allowedMentions: { parse: [] },
    });
    const done = progressMessage(
      { code: 'WOSNOV16', status: 'completed', source: 'auto' },
      counts({ success: 2 }),
    );
    expect(done.content).toBe(
      '🎁 **WOSNOV16**: done for 2 account(s).\n✅ 2 redeemed · ⏭️ 0 already claimed · ❌ 0 failed · ➖ 0 skipped\n-# Codes from whiteoutsurvival.dev',
    );
    expect(progressMessage({ code: 'X1X', status: 'expired', source: 'manual' }, counts()).content).toContain(
      s.progressHeader('X1X', 'expired', 0),
    );
    // A code that works before anyone turned gift codes on invites them to.
    expect(s.progressHeader('NEW1', 'completed', 0)).toBe(
      '🎁 **NEW1** works, but nobody has gift codes on yet: press **Turn on** above to get it.',
    );
  });

  it('announces a code the canary rejected', () => {
    expect(rejectedMessage({ code: 'NOPE1', source: 'manual' }, 'invalid')).toEqual({
      content: '❌ **NOPE1** is not a valid gift code.',
      allowedMentions: { parse: [] },
    });
    expect(rejectedMessage({ code: 'OLD1', source: 'auto' }, 'expired').content).toBe(
      '⌛ **OLD1** has expired.\n-# Codes from whiteoutsurvival.dev',
    );
  });

  it('posts a new code when nothing redeems it, with the credit for codes from whiteoutsurvival.dev', () => {
    expect(postedMessage({ code: 'VAX5g254j', source: 'manual' })).toEqual({
      content: '🎁 New gift code: **VAX5g254j**. Redeem it yourself in game.',
      allowedMentions: { parse: [] },
    });
    expect(postedMessage({ code: 'VAX5g254j', source: 'auto' }).content).toBe(
      '🎁 New gift code: **VAX5g254j**. Redeem it yourself in game.\n-# Codes from whiteoutsurvival.dev',
    );
  });

  it('writes the DMs about an account with the nickname as plain text', () => {
    expect(wrongStateDm('ELM2026', '*Frost*', '200000001', 5678)).toEqual({
      content: s.dmWrongState('ELM2026', '\\*Frost\\*', '200000001', 5678),
      allowedMentions: { parse: [] },
    });
    expect(noStateDm('ELM2026', 'Farm', '200000002').content).toBe(
      s.dmNoState('ELM2026', 'Farm', '200000002'),
    );
  });

  it('lists the last codes in /profile and says when gift codes are off', () => {
    expect(
      profileField(
        [
          { code: 'WOSNOV16', counts: counts({ success: 2, already_claimed: 1 }) },
          { code: 'ELM2026', counts: counts({ pending: 1, failed: 1 }) },
        ],
        true,
      ),
    ).toEqual({
      name: 'Gift codes (last 5)',
      value: '**WOSNOV16** · ✅ 2 · ⏭️ 1\n**ELM2026** · ❌ 1 · ⏳ 1',
    });
    expect(profileField([], false)).toEqual({
      name: 'Gift codes (last 5)',
      value: `${s.profileNone}\n${s.profileOff}`,
    });
  });
});
