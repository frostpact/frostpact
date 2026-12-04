import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { desc } from 'drizzle-orm';
import { auditLog, donations, donationsPanel } from '../../../src/core/db/schema.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import type { DonationSettings, DonationsPage } from '../../../src/modules/admin/api/types.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, NOW } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const DAY = 86_400_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const modules = {
  events: true,
  giftcodes: true,
  giftcodeRedeem: true,
  donations: true,
  portal: true,
  chat: true,
  ai: false,
};

/** A goal of 20 EUR, a coffee at 3 EUR; payments of November (NOW is 2026-11-24) and one of October. */
async function seeded() {
  const e = await adminEnv(db, { modules });
  await db.insert(donationsPanel).values({
    id: 1,
    description: 'Help us!',
    monthlyCosts: 'VPS 5€/month',
    links: [{ label: 'Ko-fi', url: 'https://ko-fi.com/example' }],
    monthlyGoal: '20.00',
    goalCurrency: 'EUR',
    coffeePrice: '3.00',
  });
  const pay = (n: number, over: Partial<typeof donations.$inferInsert>) => ({
    messageId: `m${n}`,
    kofiTransactionId: `t${n}`,
    type: 'Donation',
    isPublic: true,
    amount: '6.00',
    currency: 'EUR',
    kofiAt: ago(n * DAY),
    ...over,
  });
  await db.insert(donations).values([
    pay(1, { fromName: 'Frosty', message: 'Go ELM', announcedAt: ago(DAY), discordMessageId: 'd1' }),
    pay(2, {
      type: 'Subscription',
      isPublic: false,
      amount: '9.00',
      isSubscriptionPayment: true,
      isFirstSubscriptionPayment: true,
      announcedAt: ago(2 * DAY),
      discordMessageId: 'd2',
    }),
    // A renewal counts toward the goal and is not posted (the job marks it done without a message).
    pay(3, {
      type: 'Subscription',
      fromName: 'Frosty',
      amount: '9.00',
      isSubscriptionPayment: true,
      announcedAt: ago(3 * DAY),
    }),
    pay(4, { type: 'Shop Order', fromName: 'Ice', amount: '15.00', announcedAt: ago(4 * DAY) }),
    pay(5, {
      fromName: 'Yank',
      amount: '5.00',
      currency: 'USD',
      announcedAt: ago(5 * DAY),
      discordMessageId: 'd5',
    }),
    pay(6, {
      fromName: 'Tester',
      amount: '3.00',
      isTest: true,
      announcedAt: ago(6 * DAY),
      discordMessageId: 'd6',
    }),
    pay(30, { fromName: 'Old', amount: '12.00', announcedAt: ago(30 * DAY), discordMessageId: 'd30' }),
  ]);
  const json = async <T>(res: Response, status = 200) => {
    expect(res.status).toBe(status);
    return (await res.json()) as T;
  };
  return { ...e, json };
}

describe('GET /api/admin/donations', () => {
  it('shows the Admin the payments of the month and the goal as the announcements count it', async () => {
    const e = await seeded();
    const page = await e.json<DonationsPage>(await e.get('/api/admin/donations', await e.signIn('root')));
    expect(
      page.rows.map((r) => [r.fromName, r.type, r.amount, r.currency, r.coffees, r.announcedAt !== null]),
    ).toEqual([
      ['Frosty', 'Donation', 6, 'EUR', 2, true],
      [null, 'Subscription', 9, 'EUR', 3, true],
      ['Frosty', 'Subscription', 9, 'EUR', 3, false],
      ['Ice', 'Shop Order', 15, 'EUR', 5, false],
      ['Yank', 'Donation', 5, 'USD', null, true],
    ]);
    // Donation and Subscription, not tests, in the goal currency: 6 + 9 + 9 of 20 EUR.
    expect(page.month).toEqual({
      month: '2026-11',
      goal: { amount: 20, currency: 'EUR' },
      total: 24,
      percent: 120,
      coffeePrice: 3,
      supporters: 2,
      coffees: 8,
    });
    expect(page.previous).toMatchObject({
      month: '2026-10',
      total: 12,
      percent: 60,
      supporters: 1,
      coffees: 4,
    });
    expect(page.rows[1]).toMatchObject({ isPublic: false, message: null });
  });

  it('shows the tests on request and another month by its key', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    const tests = await e.json<DonationsPage>(await e.get('/api/admin/donations?tests=1', root));
    expect(tests.rows.map((r) => r.fromName)).toContain('Tester');
    expect(tests.month.total).toBe(24);
    const october = await e.json<DonationsPage>(await e.get('/api/admin/donations?month=2026-10', root));
    expect(october.rows.map((r) => r.fromName)).toEqual(['Old']);
    expect((await e.get('/api/admin/donations?month=2026-13', root)).status).toBe(400);
  });

  it('is for the Admins only, and needs the donations module', async () => {
    const e = await seeded();
    for (const path of ['/api/admin/donations', '/api/admin/donations/settings']) {
      expect(await e.json(await e.get(path, await e.signIn('vik')), 403)).toEqual({
        error: { code: 'forbidden', message: 'Only Admins can see this.' },
      });
    }
    await truncateAll(db);
    const off = await adminEnv(db);
    const res = await off.get('/api/admin/donations', await off.signIn('root'));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: { code: 'not_found', message: 'This part of the bot is turned off.' },
    });
  });
});

describe('GET and PUT /api/admin/donations/settings', () => {
  it('reads and saves the #donations panel through DonationsService, with one validation of the links', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    expect(await e.json<DonationSettings>(await e.get('/api/admin/donations/settings', root))).toEqual({
      description: 'Help us!',
      monthlyCosts: 'VPS 5€/month',
      links: [{ label: 'Ko-fi', url: 'https://ko-fi.com/example' }],
      monthlyGoal: '20.00 EUR',
      coffeePrice: '3.00',
      kofiWebhookPath: '/webhooks/kofi',
      lastDonationAt: ago(DAY).toISOString(),
    });
    const body = {
      description: ' Keep the bot running ',
      monthlyCosts: '',
      links: [
        { label: 'Ko-fi', url: 'https://ko-fi.com/example' },
        { label: 'PayPal', url: 'https://paypal.me/example' },
      ],
      monthlyGoal: '30 eur',
      coffeePrice: '2,50',
    };
    const saved = await e.json<DonationSettings>(
      await e.send('PUT', '/api/admin/donations/settings', root, body),
    );
    expect(saved).toMatchObject({
      description: 'Keep the bot running',
      monthlyGoal: '30.00 EUR',
      coffeePrice: '2.50',
      links: body.links,
    });
    const [row] = await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1);
    expect(row).toMatchObject({
      action: 'donations.update',
      allianceId: null,
      details: { links: 2, via: 'panel' },
    });
  });

  it('answers 422 with the messages of the bot, 403 to an R4, 400 for more than 5 links', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    const base = { description: '', monthlyCosts: '', links: [], monthlyGoal: '', coffeePrice: '' };
    const link = await e.send('PUT', '/api/admin/donations/settings', root, {
      ...base,
      links: [{ label: 'Ko-fi', url: 'http://ko-fi.com/example' }],
    });
    expect(await e.json(link, 422)).toEqual({
      error: { code: 'rejected', message: 'Please fix the links:\nLine 1: only https:// links are allowed.' },
    });
    const goal = await e.send('PUT', '/api/admin/donations/settings', root, { ...base, monthlyGoal: 'lots' });
    expect(await e.json(goal, 422)).toEqual({
      error: {
        code: 'rejected',
        message: 'Please fix these fields:\nMonthly goal: write an amount and a currency, e.g. "20 EUR".',
      },
    });
    const r5 = await e.send('PUT', '/api/admin/donations/settings', await e.signIn('vik'), base);
    expect(await e.json(r5, 403)).toEqual({
      error: { code: 'forbidden', message: coreStrings.noPermission },
    });
    const six = Array.from({ length: 6 }, (_, i) => ({ label: `L${i}`, url: 'https://ko-fi.com/example' }));
    expect((await e.send('PUT', '/api/admin/donations/settings', root, { ...base, links: six })).status).toBe(
      400,
    );
  });
});
