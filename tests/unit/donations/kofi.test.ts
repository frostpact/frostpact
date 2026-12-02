// tests/unit/donations/kofi.test.ts
import { describe, expect, it } from 'vitest';
import {
  KOFI_TEST_TRANSACTION_ID,
  parseKofiPayload,
  readKofiData,
  tokenMatches,
} from '../../../src/modules/donations/kofi.ts';
import { KOFI_TOKEN, kofiPayload, kofiRequest } from '../../fakes/kofi.ts';

function parsed(over: Record<string, unknown> = {}) {
  const r = parseKofiPayload(kofiPayload(over));
  if (!r.ok) throw new Error(`unexpected failure: ${r.fields.join(', ')}`);
  return r.donation;
}

describe('readKofiData', () => {
  it('reads the JSON in the data field of the form, also with a charset', () => {
    const req = kofiRequest({ a: 1 }, 'application/x-www-form-urlencoded; charset=utf-8');
    expect(readKofiData(req.headers['content-type'], req.body)).toEqual({ ok: true, data: { a: 1 } });
  });
  it('refuses another content type with 415', () => {
    const req = kofiRequest({ a: 1 }, 'application/json');
    expect(readKofiData(req.headers['content-type'], req.body)).toEqual({
      ok: false,
      status: 415,
      reason: 'content-type',
    });
    expect(readKofiData(undefined, req.body)).toMatchObject({ ok: false, status: 415 });
  });
  it('refuses a form without data, broken JSON and JSON that is not an object with 400', () => {
    const type = 'application/x-www-form-urlencoded';
    expect(readKofiData(type, Buffer.from('other=1'))).toEqual({ ok: false, status: 400, reason: 'no-data' });
    expect(readKofiData(type, Buffer.from('data=%7Bnope'))).toEqual({
      ok: false,
      status: 400,
      reason: 'json',
    });
    expect(readKofiData(type, kofiRequest([1, 2]).body)).toEqual({ ok: false, status: 400, reason: 'json' });
    expect(readKofiData(type, kofiRequest('text').body)).toEqual({ ok: false, status: 400, reason: 'json' });
  });
});

describe('tokenMatches', () => {
  it('accepts only the same token', () => {
    expect(tokenMatches(KOFI_TOKEN, KOFI_TOKEN)).toBe(true);
    expect(tokenMatches('other-token-of-same-size!', KOFI_TOKEN)).toBe(false);
    expect(tokenMatches('short', KOFI_TOKEN)).toBe(false);
    expect(tokenMatches('', KOFI_TOKEN)).toBe(false);
    expect(tokenMatches(undefined, KOFI_TOKEN)).toBe(false);
    expect(tokenMatches(42, KOFI_TOKEN)).toBe(false);
  });
});

describe('parseKofiPayload', () => {
  it('reads a public donation', () => {
    expect(parsed()).toEqual({
      messageId: 'msg-1',
      transactionId: 'b4f1c2d3-0000-4000-8000-000000000001',
      type: 'Donation',
      isPublic: true,
      fromName: 'Frosty Jo',
      message: 'Keep the servers warm, chiefs!',
      amount: '3.00',
      currency: 'EUR',
      tierName: null,
      isSubscriptionPayment: false,
      isFirstSubscriptionPayment: false,
      isTest: false,
      kofiAt: new Date('2026-11-24T10:00:00Z'),
    });
  });
  it('drops name and message of a private donation, and of one without is_public', () => {
    expect(parsed({ is_public: false })).toMatchObject({ isPublic: false, fromName: null, message: null });
    const rest = kofiPayload();
    delete rest.is_public;
    const r = parseKofiPayload(rest);
    expect(r.ok && r.donation).toMatchObject({ isPublic: false, fromName: null, message: null });
  });
  it('accepts null flags (null is_public means private) and a non-string email', () => {
    const d = parsed({
      is_public: null,
      is_subscription_payment: null,
      is_first_subscription_payment: null,
      email: 42,
    });
    expect(d).toMatchObject({
      isPublic: false,
      fromName: null,
      message: null,
      isSubscriptionPayment: false,
      isFirstSubscriptionPayment: false,
      isTest: false,
    });
    expect(parsed({ from_name: 'Jo Example', email: { a: 1 } }).isTest).toBe(false);
  });
  it('never keeps the email, the shipping address or the shop items', () => {
    const d = parsed({ shipping: { full_name: 'Jo' }, shop_items: [{ direct_link_code: 'x' }] });
    expect(JSON.stringify(d)).not.toMatch(/example\.org|full_name|direct_link_code/);
  });
  it('writes the amount with two decimals and the currency in capitals', () => {
    expect(parsed({ amount: '3' }).amount).toBe('3.00');
    expect(parsed({ amount: '12.5' }).amount).toBe('12.50');
    expect(parsed({ amount: 3 }).amount).toBe('3.00');
    expect(parsed({ amount: '007.10' }).amount).toBe('7.10');
    expect(parsed({ currency: 'eur' }).currency).toBe('EUR');
  });
  it('turns blank names and messages into null and cuts very long ones', () => {
    expect(parsed({ from_name: '   ', message: '' })).toMatchObject({ fromName: null, message: null });
    expect(parsed({ message: 'x'.repeat(5000) }).message).toHaveLength(2000);
    expect(parsed({ from_name: 'y'.repeat(500) }).fromName).toHaveLength(200);
  });
  it('lists the fields it cannot read, never their values', () => {
    const r = parseKofiPayload(
      kofiPayload({ amount: '-1', timestamp: 'yesterday', currency: 'EURO', message_id: '' }),
    );
    expect(r).toEqual({
      ok: false,
      fields: expect.arrayContaining(['amount', 'timestamp', 'currency', 'message_id']) as unknown,
    });
  });
  it('reads subscription flags and the tier', () => {
    expect(
      parsed({
        type: 'Subscription',
        is_subscription_payment: true,
        is_first_subscription_payment: true,
        tier_name: 'Furnace keeper',
      }),
    ).toMatchObject({
      type: 'Subscription',
      isSubscriptionPayment: true,
      isFirstSubscriptionPayment: true,
      tierName: 'Furnace keeper',
    });
  });
  it('recognises the test Ko-fi sends from its Webhooks page', () => {
    expect(parsed({ kofi_transaction_id: KOFI_TEST_TRANSACTION_ID }).isTest).toBe(true);
    expect(parsed({ from_name: 'Jo Example', email: 'jo.example@example.com' }).isTest).toBe(true);
    expect(parsed({ from_name: 'Jo Example', email: 'jo@example.org' }).isTest).toBe(false);
    expect(parsed().isTest).toBe(false);
  });
});
