import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { donations, donationsPanel } from '../../../src/core/db/schema.ts';
import type { PortalDonations } from '../../../src/modules/portal/api/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';
import { testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const NOW = new Date('2026-12-01T10:00:00Z');
let seq = 0;

async function setup() {
  const e = await portalEnv(db);
  e.clock.now = NOW;
  const sasha = await portalPerson(db, 'sasha');
  await e.members.addApproved(
    sasha.id,
    e.elm.id,
    lookedUp('411111301', { nickname: 'Sasha' }),
    'R2',
    testIdentity('seed'),
    NOW,
  );
  const tim = await portalPerson(db, 'tim');
  await e.members.submitRequest(tim.id, e.elm.id, lookedUp('411111302', { nickname: 'Tim' }), NOW);
  return { ...e, cookie: await e.portalCookie(sasha.id), timCookie: await e.portalCookie(tim.id) };
}

async function panel(over: Partial<typeof donationsPanel.$inferInsert> = {}) {
  await db.insert(donationsPanel).values({
    id: 1,
    description: 'Keep **ELM** running',
    monthlyCosts: 'VPS 10 EUR',
    links: [
      { label: 'PayPal', url: 'https://paypal.me/example' },
      { label: 'Ko-fi', url: 'https://ko-fi.com/example' },
    ],
    monthlyGoal: '50.00',
    goalCurrency: 'EUR',
    coffeePrice: '3.00',
    ...over,
  });
}

async function donate(over: Partial<typeof donations.$inferInsert> = {}) {
  seq += 1;
  await db.insert(donations).values({
    messageId: `m${seq}`,
    kofiTransactionId: `tx-secret-${seq}`,
    type: 'Donation',
    isPublic: true,
    fromName: 'Frosty',
    message: null,
    amount: '3.00',
    currency: 'EUR',
    kofiAt: new Date(NOW.getTime() - seq * 60_000),
    announcedAt: NOW,
    discordMessageId: String(seq),
    ...over,
  });
}

describe('donations', () => {
  it('gives the panel, the goal of the month and the supporters, without amounts or private data', async () => {
    const e = await setup();
    await panel();
    const dec = (d: number) => new Date(`2026-12-0${d}T08:00:00Z`);
    await donate({ amount: '6.00', message: 'Keep it burning', kofiAt: dec(1), isPublic: true });
    await donate({
      amount: '3.00',
      isPublic: false,
      fromName: 'Secret Jo',
      message: 'private words',
      kofiAt: new Date('2026-12-01T07:00:00Z'),
    });
    await donate({ amount: '10.00', currency: 'USD', kofiAt: new Date('2026-12-01T06:00:00Z') });
    await donate({
      amount: '100.00',
      isTest: true,
      fromName: 'TestDude',
      kofiAt: new Date('2026-12-01T05:00:00Z'),
    });
    await donate({
      type: 'Shop Order',
      amount: '20.00',
      fromName: 'Shopper',
      kofiAt: new Date('2026-12-01T04:00:00Z'),
    });
    await donate({ fromName: 'Old', kofiAt: new Date('2026-11-30T23:00:00Z') });
    const res = await e.portalGet('/api/portal/donations', e.cookie);
    expect(res.status).toBe(200);
    const raw = await res.text();
    const body = JSON.parse(raw) as PortalDonations;
    expect(body.description).toBe('Keep **ELM** running');
    expect(body.monthlyCosts).toBe('VPS 10 EUR');
    expect(body.links).toEqual([
      { label: 'Ko-fi', url: 'https://ko-fi.com/example', kofi: true },
      { label: 'PayPal', url: 'https://paypal.me/example', kofi: false },
    ]);
    expect(body.goal).toEqual({ month: '2026-12', amount: 50, currency: 'EUR', total: 9, percent: 18 });
    expect(body.supporters.map((s) => s.name)).toEqual(['Frosty', null, 'Frosty', 'Old']);
    expect(body.supporters[0]).toMatchObject({ message: 'Keep it burning', kind: 'donation', coffees: 2 });
    expect(body.supporters[1]).toMatchObject({ name: null, message: null, coffees: 1 });
    expect(body.supporters[2]).toMatchObject({ coffees: null });
    expect(raw).not.toMatch(/TestDude|Shopper|Secret Jo|private words|tx-secret|amount"?:\s*(6|3|10)\b/);
    for (const s of body.supporters)
      expect(Object.keys(s).sort()).toEqual(['at', 'coffees', 'kind', 'message', 'name']);
  });

  it('without a panel row: empty text, no links, no goal, the announced supporters', async () => {
    const e = await setup();
    await donate();
    const body = (await (await e.portalGet('/api/portal/donations', e.cookie)).json()) as PortalDonations;
    expect(body).toMatchObject({ description: '', monthlyCosts: '', links: [], goal: null });
    expect(body.supporters).toHaveLength(1);
  });

  it('keeps a malformed or non-https link out of the way', async () => {
    const e = await setup();
    await panel({
      links: [
        { label: 'Bad', url: 'not a url' },
        { label: 'Ko-fi', url: 'https://ko-fi.com/example' },
      ],
    });
    const res = await e.portalGet('/api/portal/donations', e.cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as PortalDonations;
    expect(body.links).toEqual([{ label: 'Ko-fi', url: 'https://ko-fi.com/example', kofi: true }]);
  });

  it('shows a first subscription payment as a subscription', async () => {
    const e = await setup();
    await donate({ type: 'Subscription', isFirstSubscriptionPayment: true, isSubscriptionPayment: true });
    await donate({ type: 'Subscription', isFirstSubscriptionPayment: false, fromName: 'Renewal' });
    const body = (await (await e.portalGet('/api/portal/donations', e.cookie)).json()) as PortalDonations;
    expect(body.supporters.map((s) => s.kind)).toEqual(['subscription']);
  });

  it('shows only the last 10 announced', async () => {
    const e = await setup();
    for (let i = 0; i < 12; i += 1) await donate();
    const body = (await (await e.portalGet('/api/portal/donations', e.cookie)).json()) as PortalDonations;
    expect(body.supporters).toHaveLength(10);
  });

  it('refuses a member waiting (403) and no session (401)', async () => {
    const e = await setup();
    expect((await e.portalGet('/api/portal/donations', e.timCookie)).status).toBe(403);
    expect((await e.portalGet('/api/portal/donations')).status).toBe(401);
  });
});
