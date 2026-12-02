// tests/fakes/kofi.ts
import type { HttpRequest } from '../../src/core/http.ts';
import type { KofiDonation } from '../../src/modules/donations/kofi.ts';

export const KOFI_TOKEN = 'test-verification-token';

/** A Ko-fi webhook payload as Ko-fi sends it (public one-off donation), with overrides. */
export function kofiPayload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    verification_token: KOFI_TOKEN,
    message_id: 'msg-1',
    timestamp: '2026-11-24T10:00:00Z',
    type: 'Donation',
    is_public: true,
    from_name: 'Frosty Jo',
    message: 'Keep the servers warm, chiefs!',
    amount: '3.00',
    url: 'https://ko-fi.com/Home/CoffeeShop?txid=abc',
    email: 'jo@example.org',
    currency: 'EUR',
    is_subscription_payment: false,
    is_first_subscription_payment: false,
    kofi_transaction_id: 'b4f1c2d3-0000-4000-8000-000000000001',
    shop_items: null,
    tier_name: null,
    shipping: null,
    ...over,
  };
}

/** The HTTP request Ko-fi makes: a form with one `data` field holding the JSON. */
export function kofiRequest(data: unknown, contentType = 'application/x-www-form-urlencoded'): HttpRequest {
  return {
    headers: { 'content-type': contentType },
    body: Buffer.from(new URLSearchParams({ data: JSON.stringify(data) }).toString()),
  };
}

/** A parsed donation (what kofi.ts returns), with overrides. */
export function kofiDonation(over: Partial<KofiDonation> = {}): KofiDonation {
  return {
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
    ...over,
  };
}
