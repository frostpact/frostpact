import type {
  GiftCodeRedeemer,
  GiftCodeSource,
  RedeemRequest,
  RedeemResult,
  SourceResult,
} from '../../src/adapters/giftCodes.ts';

/** Answers success unless a test sets `answer`; keeps every request. */
export class FakeRedeemer implements GiftCodeRedeemer {
  readonly calls: RedeemRequest[] = [];
  /** `n` counts the requests, this one included. */
  answer: (req: RedeemRequest, n: number) => RedeemResult = () => ({ kind: 'success' });

  async redeem(req: RedeemRequest): Promise<RedeemResult> {
    this.calls.push({ ...req });
    return this.answer(req, this.calls.length);
  }

  /** "code fid" of every request, in order. */
  requests(): string[] {
    return this.calls.map((c) => `${c.code} ${c.fid}`);
  }
}

export class FakeCodeSource implements GiftCodeSource {
  result: SourceResult = { status: 'ok', codes: [] };
  calls = 0;

  async activeCodes(): Promise<SourceResult> {
    this.calls++;
    return this.result;
  }
}
