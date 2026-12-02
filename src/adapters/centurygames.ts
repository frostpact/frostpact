import { createHash } from 'node:crypto';
import { z } from 'zod';
import { shortText, type GiftCodeRedeemer, type RedeemRequest, type RedeemResult } from './giftCodes.ts';

const PAGE = 'https://wos-giftcode.centurygame.com';

/** The form of the page: its fields plus `sign`, the MD5 of `k=v` sorted by key, joined by `&`, then the key. */
export function signedForm(fields: Record<string, string>, key: string): URLSearchParams {
  const encoded = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join('&');
  const sign = createHash('md5')
    .update(encoded + key)
    .digest('hex');
  return new URLSearchParams({ sign, ...fields });
}

const answerSchema = z.object({ err_code: z.number().int(), msg: z.string().optional() });

/**
 * The err_codes the bot understands: the observed answers of the official gift code API. Any other err_code is
 * `unknown`, and a run of them pauses the queue.
 */
const BY_ERR_CODE = new Map<number, RedeemResult>([
  [20000, { kind: 'success' }],
  [40008, { kind: 'already_claimed' }],
  // SAME TYPE EXCHANGE: the account already redeemed a code of the same type, so this one gives it nothing. Counted as
  // already claimed, never as redeemed.
  [40011, { kind: 'already_claimed' }],
  [40014, { kind: 'invalid_code' }],
  [40007, { kind: 'expired' }],
  [40005, { kind: 'used_up' }],
  [40020, { kind: 'wrong_state' }],
  [40006, { kind: 'not_eligible', reason: 'furnace level too low' }],
  [40017, { kind: 'not_eligible', reason: 'needs a purchase' }],
  [40018, { kind: 'not_eligible', reason: 'needs a VIP level' }],
  [40019, { kind: 'too_frequent' }],
  [40004, { kind: 'unavailable', reason: 'timeout, retry (40004)' }],
]);

/** An answer outside the known err_codes that asks for a check (captcha, verification) or rejects the signature. */
const CHECK_REQUESTED = /captcha|verif|sign error/i;

export interface CenturyGamesOptions {
  /** Says who is asking, e.g. "Frostpact/1a2b3c4 (+https://github.com/frostpact/frostpact; alliance gift code redeemer; one request at a time)". */
  userAgent: string;
  /**
   * The key the official gift code page appends to its form before hashing it: GIFTCODE_SIGN_KEY. The project ships none:
   * without it the bot builds no redeemer.
   */
  signKey: string;
  url?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  now?: () => Date;
}

/**
 * Redeems a code the way the official page does: one signed POST, with an honest User-Agent and the page's Origin
 * and Referer, nothing else (no browser headers). Never solves or works around a check: that is `blocked`.
 */
export class CenturyGamesRedeemer implements GiftCodeRedeemer {
  private readonly userAgent: string;
  private readonly signKey: string;
  private readonly url: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(opts: CenturyGamesOptions) {
    this.userAgent = opts.userAgent;
    this.signKey = opts.signKey;
    this.url = opts.url ?? 'https://wos-giftcode-api.centurygame.com/api/gift_code';
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
    this.now = opts.now ?? (() => new Date());
  }

  async redeem(req: RedeemRequest): Promise<RedeemResult> {
    // A new time at every attempt: the page does the same.
    const time = String(Math.floor(this.now().getTime() / 1000));
    const body = signedForm({ fid: req.fid, cdk: req.code, kid: String(req.kid), time }, this.signKey);
    let res: Response;
    let text: string;
    try {
      res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': this.userAgent,
          Origin: PAGE,
          Referer: `${PAGE}/`,
        },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      text = await res.text();
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return { kind: 'unavailable', reason: timedOut ? 'timeout' : 'network error' };
    }
    const answer = parseAnswer(text);
    const known = answer ? BY_ERR_CODE.get(answer.err_code) : undefined;
    // Before the HTTP status: a check stops the queue even when it comes with 429 or 503.
    if (!known && CHECK_REQUESTED.test(text))
      return { kind: 'blocked', reason: `the answer asks for a check: ${shortText(text)}` };
    if (res.status === 429 || res.status >= 500) return { kind: 'unavailable', reason: `HTTP ${res.status}` };
    if (res.status === 403) return { kind: 'blocked', reason: 'HTTP 403' };
    if (known) return known;
    if (!res.ok) return { kind: 'unknown', detail: `HTTP ${res.status}: ${shortText(text)}` };
    if (answer)
      return { kind: 'unknown', detail: `err_code ${answer.err_code}: ${shortText(answer.msg ?? '')}` };
    return { kind: 'unknown', detail: `unexpected answer: ${shortText(text)}` };
  }
}

function parseAnswer(text: string): z.infer<typeof answerSchema> | null {
  try {
    const parsed = answerSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
