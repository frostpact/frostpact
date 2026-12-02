import { describe, expect, it } from 'vitest';
import { GIFTCODE_REDEEM_OFF, giftCodeStatusText } from '@admin/domain/labels';

describe('the gift code pages without automatic redemption', () => {
  it('writes every status as Posted when nothing redeems the codes, and the labels of the bot otherwise', () => {
    expect(giftCodeStatusText('validating', true)).toBe('Checking');
    expect(giftCodeStatusText('active', true)).toBe('Being redeemed');
    expect(giftCodeStatusText('validating', false)).toBe('Posted');
    expect(giftCodeStatusText('expired', false)).toBe('Posted');
  });

  it('says why nothing is redeemed', () => {
    expect(GIFTCODE_REDEEM_OFF).toBe(
      "Automatic redemption isn't configured on this installation: the bot posts each new code in #gift-codes, and members redeem it in game.",
    );
  });
});
