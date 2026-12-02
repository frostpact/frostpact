// tests/int/donations/donationRepo.test.ts
import { eq } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { donations, donationsPanel, jobs } from '../../../src/core/db/schema.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import { ANNOUNCE_JOB, DonationRepo, type DonationRow } from '../../../src/modules/donations/donationRepo.ts';
import type { KofiDonation } from '../../../src/modules/donations/kofi.ts';
import { kofiDonation } from '../../fakes/kofi.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const now = new Date('2026-11-24T10:00:05Z');
const repo = () => new DonationRepo(db, new Scheduler(db, pino({ level: 'silent' })));

async function add(r: DonationRepo, over: Partial<KofiDonation>): Promise<DonationRow> {
  const d = kofiDonation(over);
  await r.insertNew(d, now);
  const [row] = await db.select().from(donations).where(eq(donations.messageId, d.messageId));
  if (!row) throw new Error(`donation ${d.messageId} not saved`);
  return row;
}

describe('DonationRepo', () => {
  it('saves a new donation with its announcement job', async () => {
    const r = repo();
    expect(await r.insertNew(kofiDonation(), now)).toBe(true);
    const [row] = await db.select().from(donations);
    expect(row).toMatchObject({
      messageId: 'msg-1',
      amount: '3.00',
      currency: 'EUR',
      fromName: 'Frosty Jo',
      isTest: false,
      receivedAt: now,
      announcedAt: null,
    });
    expect(await db.select().from(jobs)).toEqual([
      expect.objectContaining({
        type: ANNOUNCE_JOB,
        payload: { donationId: row?.id },
        dedupeKey: `${ANNOUNCE_JOB}:${row?.id}`,
        maxAttempts: 5,
        runAt: now,
      }),
    ]);
  });

  it('ignores a message id it already has: no second row, no second job', async () => {
    const r = repo();
    await r.insertNew(kofiDonation(), now);
    expect(await r.insertNew(kofiDonation({ amount: '99.00' }), now)).toBe(false);
    expect(await db.select().from(donations)).toHaveLength(1);
    expect(await db.select().from(jobs)).toHaveLength(1);
  });

  it('reads a row back and marks it announced', async () => {
    const r = repo();
    const row = await add(r, {});
    expect(await r.get(row.id)).toMatchObject({ id: row.id, announcedAt: null });
    await r.markAnnounced(row.id, now, 'discord-1');
    expect(await r.get(row.id)).toMatchObject({ announcedAt: now, discordMessageId: 'discord-1' });
    expect(await r.get(row.id + 100)).toBeNull();
  });

  it('adds up the real donations of the month in one currency, up to the given one', async () => {
    const r = repo();
    await add(r, { messageId: 'prev-month', kofiAt: new Date('2026-10-31T23:59:59Z'), amount: '50.00' });
    const first = await add(r, { messageId: 'a', kofiAt: new Date('2026-11-01T00:00:00Z'), amount: '5.00' });
    await add(r, {
      messageId: 'usd',
      kofiAt: new Date('2026-11-02T00:00:00Z'),
      amount: '7.00',
      currency: 'USD',
    });
    const test = await add(r, {
      messageId: 'test',
      kofiAt: new Date('2026-11-03T00:00:00Z'),
      amount: '9.00',
      isTest: true,
    });
    await add(r, {
      messageId: 'shop',
      kofiAt: new Date('2026-11-04T00:00:00Z'),
      amount: '11.00',
      type: 'Shop Order',
    });
    const sub = await add(r, {
      messageId: 'sub',
      kofiAt: new Date('2026-11-05T00:00:00Z'),
      amount: '3.00',
      type: 'Subscription',
    });
    const later = await add(r, {
      messageId: 'later',
      kofiAt: new Date('2026-11-20T00:00:00Z'),
      amount: '4.00',
    });
    expect(await r.monthTotalCents(first, 'EUR')).toBe(500);
    expect(await r.monthTotalCents(test, 'EUR')).toBe(500);
    expect(await r.monthTotalCents(sub, 'EUR')).toBe(800);
    expect(await r.monthTotalCents(later, 'EUR')).toBe(1200);
    expect(await r.monthTotalCents(later, 'USD')).toBe(700);
  });

  it('orders donations at the same instant by id', async () => {
    const r = repo();
    const at = new Date('2026-11-10T12:00:00Z');
    const one = await add(r, { messageId: 'one', kofiAt: at });
    const two = await add(r, { messageId: 'two', kofiAt: at });
    expect(await r.monthTotalCents(one, 'EUR')).toBe(300);
    expect(await r.monthTotalCents(two, 'EUR')).toBe(600);
  });

  it('reads the goal, the coffee price and the Ko-fi link of the panel', async () => {
    expect(await repo().panelSettings()).toEqual({
      goalCents: null,
      goalCurrency: null,
      coffeePriceCents: null,
      kofiUrl: null,
    });
    await db.insert(donationsPanel).values({
      id: 1,
      links: [
        { label: 'PayPal', url: 'https://paypal.me/example' },
        { label: 'Ko-fi', url: 'https://ko-fi.com/example' },
      ],
      monthlyGoal: '20.00',
      goalCurrency: 'EUR',
      coffeePrice: '3.00',
    });
    expect(await repo().panelSettings()).toEqual({
      goalCents: 2000,
      goalCurrency: 'EUR',
      coffeePriceCents: 300,
      kofiUrl: 'https://ko-fi.com/example',
    });
  });
});
