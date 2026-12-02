/** The shortest and the longest gift code. */
export const GIFT_CODE_MIN_LENGTH = 3;
export const GIFT_CODE_MAX_LENGTH = 32;
/** Gift codes are letters and digits (e.g. VAX5g254j): nothing else is ever sent to the game or shown. */
export const GIFT_CODE_PATTERN = new RegExp(`^[A-Za-z0-9]{${GIFT_CODE_MIN_LENGTH},${GIFT_CODE_MAX_LENGTH}}$`);

export interface RedeemRequest {
  fid: string;
  /** The state of the account: the game refuses a wrong one (40020). */
  kid: number;
  code: string;
}

/**
 * What one redemption request told us, read from `err_code` (never from the text of `msg`): the observed answers of the
 * official gift code API.
 */
export type RedeemResult =
  /** 20000: the account has the rewards. */
  | { kind: 'success' }
  /** 40008: this account already redeemed this code; 40011: it redeemed one of the same type. */
  | { kind: 'already_claimed' }
  /** 40014: the code does not exist. */
  | { kind: 'invalid_code' }
  /** 40007: the code has expired. */
  | { kind: 'expired' }
  /** 40005: the code reached its redemption limit, for everyone. */
  | { kind: 'used_up' }
  /** 40020: the state (kid) does not match the account. */
  | { kind: 'wrong_state' }
  /** 40006 (furnace level), 40017 and 40018 (purchase, VIP): this account cannot redeem this code. */
  | { kind: 'not_eligible'; reason: string }
  /** 40019: too many requests for this account. */
  | { kind: 'too_frequent' }
  /** 40004 (a timeout of the server), HTTP 429 and 5xx, timeouts and network errors: try again later. */
  | { kind: 'unavailable'; reason: string }
  /** HTTP 403, an answer that asks for a captcha or a verification, a rejected signature: the bot stops, an Admin looks. */
  | { kind: 'blocked'; reason: string }
  /** Any other answer. */
  | { kind: 'unknown'; detail: string };

/** Redeems one code for one account (`adapters/centurygames.ts`). */
export interface GiftCodeRedeemer {
  /** Never throws: every failure is a result. */
  redeem(req: RedeemRequest): Promise<RedeemResult>;
}

export type SourceResult = { status: 'ok'; codes: string[] } | { status: 'unavailable'; reason: string };

/** Where new codes are found automatically (`adapters/codesource.ts`). */
export interface GiftCodeSource {
  /** The codes listed as active that match GIFT_CODE_PATTERN, each once. Never throws. */
  activeCodes(): Promise<SourceResult>;
}

/** Collapses whitespace and cuts a text from an outside service, for logs and #bot-log. */
export function shortText(text: string, max = 100): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}
