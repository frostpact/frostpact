import type { GiftCodeRedeemer, RedeemRequest, RedeemResult } from '../../src/adapters/giftCodes.ts';

/**
 * The game of the end-to-end server: every code works, and each answer takes a while, so the
 * page shows a new code Checking, then Being redeemed.
 */
export class E2eRedeemer implements GiftCodeRedeemer {
  private readonly answerMs: number;

  constructor(answerMs = 2_500) {
    this.answerMs = answerMs;
  }

  async redeem(_req: RedeemRequest): Promise<RedeemResult> {
    await new Promise((resolve) => setTimeout(resolve, this.answerMs));
    return { kind: 'success' };
  }
}
