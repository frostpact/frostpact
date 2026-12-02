import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * The transaction id of the test Ko-fi sends from its Webhooks page. Together with the "Jo Example" name and an
 * @example.com address it marks a test (still to confirm with the test button of a real Ko-fi page).
 */
export const KOFI_TEST_TRANSACTION_ID = '00000000-1111-2222-3333-444444444444';
const MAX_NAME = 200;
const MAX_MESSAGE = 2000;
const MAX_TIER = 100;

/** A Ko-fi payment as the bot keeps it: never the email, the shipping address or the shop items. */
export interface KofiDonation {
  messageId: string;
  transactionId: string;
  type: string;
  isPublic: boolean;
  /** Only when the donor made the donation public. */
  fromName: string | null;
  /** Only when the donor made the donation public. */
  message: string | null;
  /** Two decimals, e.g. "3.00". */
  amount: string;
  /** Three capital letters, e.g. "EUR". */
  currency: string;
  tierName: string | null;
  isSubscriptionPayment: boolean;
  isFirstSubscriptionPayment: boolean;
  isTest: boolean;
  kofiAt: Date;
}

export type KofiRead =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: 400 | 415; reason: 'content-type' | 'no-data' | 'json' };

/** Ko-fi posts a form with one `data` field that holds the JSON payload. */
export function readKofiData(contentType: string | undefined, body: Buffer): KofiRead {
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return { ok: false, status: 415, reason: 'content-type' };
  const raw = new URLSearchParams(body.toString('utf8')).get('data');
  if (raw === null) return { ok: false, status: 400, reason: 'no-data' };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, reason: 'json' };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data))
    return { ok: false, status: 400, reason: 'json' };
  return { ok: true, data: data as Record<string, unknown> };
}

/** Constant-time comparison: hashing first gives both sides the same length. */
export function tokenMatches(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/** Optional text: trimmed, blank as null, cut to `max` characters (a long message must not lose the donation). */
const optionalText = (max: number) =>
  z
    .string()
    .nullish()
    .transform((v) => {
      const t = v?.trim() ?? '';
      return t.length > 0 ? t.slice(0, max) : null;
    });

const payloadSchema = z.object({
  message_id: z.string().trim().min(1).max(200),
  kofi_transaction_id: z.string().trim().min(1).max(200),
  timestamp: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'not a date'),
  type: z.string().trim().min(1).max(50),
  is_public: z.boolean().nullish(),
  from_name: optionalText(MAX_NAME),
  message: optionalText(MAX_MESSAGE),
  amount: z
    .union([z.string(), z.number()])
    .transform((v) => String(v).trim())
    .pipe(z.string().regex(/^\d{1,10}(\.\d{1,2})?$/)),
  currency: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/)
    .transform((v) => v.toUpperCase()),
  tier_name: optionalText(MAX_TIER),
  is_subscription_payment: z.boolean().nullish(),
  is_first_subscription_payment: z.boolean().nullish(),
  /** Read only to recognise Ko-fi's test; never kept. Any value is accepted: it must not lose a payment. */
  email: z.unknown(),
});

export type KofiParse = { ok: true; donation: KofiDonation } | { ok: false; fields: string[] };

export function parseKofiPayload(data: Record<string, unknown>): KofiParse {
  const result = payloadSchema.safeParse(data);
  if (!result.success) {
    return { ok: false, fields: [...new Set(result.error.issues.map((i) => i.path.join('.')))] };
  }
  const p = result.data;
  const isPublic = p.is_public === true;
  return {
    ok: true,
    donation: {
      messageId: p.message_id,
      transactionId: p.kofi_transaction_id,
      type: p.type,
      isPublic,
      fromName: isPublic ? p.from_name : null,
      message: isPublic ? p.message : null,
      amount: twoDecimals(p.amount),
      currency: p.currency,
      tierName: p.tier_name,
      isSubscriptionPayment: p.is_subscription_payment === true,
      isFirstSubscriptionPayment: p.is_first_subscription_payment === true,
      isTest: isKofiTest(p.kofi_transaction_id, p.from_name, typeof p.email === 'string' ? p.email : null),
      kofiAt: new Date(p.timestamp),
    },
  };
}

function twoDecimals(amount: string): string {
  const [whole = '0', fraction = ''] = amount.split('.');
  return `${String(Number(whole))}.${fraction.padEnd(2, '0')}`;
}

function isKofiTest(transactionId: string, fromName: string | null, email: string | null): boolean {
  return (
    transactionId === KOFI_TEST_TRANSACTION_ID ||
    (fromName === 'Jo Example' && /@example\.com$/i.test(email ?? ''))
  );
}
