import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, donationsPanel } from '../../../src/core/db/schema.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { DonationsService, registerDonationsPanel } from '../../../src/modules/structure/donations.ts';
import { structureStrings } from '../../../src/modules/structure/strings.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { actorOf, structureEnv } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function env() {
  const e = await structureEnv(db, {
    alliances: [{ tag: 'ELM', kind: 'main' }],
    panelKinds: ['welcome', 'admin', 'staff'],
  });
  const service = new DonationsService({ db, audit: e.audit, setup: e.setup });
  registerDonationsPanel(e.panels, service, e.repo);
  await e.setup.apply();
  const channelId = (await e.setup.channelId('donations', null)) ?? '';
  return { ...e, service, channelId };
}

const admin = actorOf(0, null, 'admin', true);

describe('DonationsService', () => {
  it('posts the default panel on setup', async () => {
    const { gw, channelId } = await env();
    expect(gw.messagesIn(channelId)[0]?.embeds?.[0]?.data.title).toBe('Support ELM');
  });

  it('saves the content and refreshes the panel in place', async () => {
    const { gw, service, channelId } = await env();
    await service.update(admin, {
      description: 'Help us!',
      monthlyCosts: 'VPS 5€/month',
      linksText: 'Ko-fi | https://ko-fi.com/example\nPayPal | https://paypal.me/example',
      goalText: '',
      coffeeText: '',
    });
    expect(await service.get()).toMatchObject({
      description: 'Help us!',
      links: [{ label: 'Ko-fi' }, { label: 'PayPal' }],
    });
    const messages = gw.messagesIn(channelId);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.embeds?.[0]?.data.description).toBe('Help us!');
    expect(messages[0]?.components?.[0]?.components).toHaveLength(2);
  });

  it('puts the previous content back when Discord rejects the panel', async () => {
    const { gw, service, channelId } = await env();
    const saved = {
      description: 'Help us!',
      monthlyCosts: '',
      linksText: 'Ko-fi | https://ko-fi.com/example',
      goalText: '',
      coffeeText: '',
    };
    await service.update(admin, saved);
    const before = await service.get();
    gw.failOn = 'editMessage';
    const failed = service.update(admin, {
      description: 'New',
      monthlyCosts: 'x',
      linksText: '',
      goalText: '',
      coffeeText: '',
    });
    await expect(failed).rejects.toBeInstanceOf(UserFacingError);
    await expect(failed).rejects.toThrow(structureStrings.donationsPublishFailed);
    expect(await service.get()).toEqual(before);
    expect(gw.messagesIn(channelId)[0]?.embeds?.[0]?.data.description).toBe('Help us!');
    expect(await db.select().from(auditLog)).toHaveLength(1);
  });

  it('removes a first save that Discord rejects', async () => {
    const { gw, service } = await env();
    gw.failOn = 'editMessage';
    await expect(
      service.update(admin, {
        description: 'New',
        monthlyCosts: '',
        linksText: '',
        goalText: '',
        coffeeText: '',
      }),
    ).rejects.toThrow(structureStrings.donationsPublishFailed);
    expect(await db.select().from(donationsPanel)).toEqual([]);
    expect(await service.get()).toEqual({
      description: '',
      monthlyCosts: '',
      links: [],
      monthlyGoal: '',
      coffeePrice: '',
    });
    expect(await db.select().from(auditLog)).toHaveLength(0);
  });

  it('rejects non-admins and invalid links', async () => {
    const { service } = await env();
    await expect(
      service.update(actorOf(5, 1), {
        description: '',
        monthlyCosts: '',
        linksText: '',
        goalText: '',
        coffeeText: '',
      }),
    ).rejects.toThrow(/permission/);
    await expect(
      service.update(admin, {
        description: '',
        monthlyCosts: '',
        linksText: 'Ko-fi | http://ko-fi.com/example',
        goalText: '',
        coffeeText: '',
      }),
    ).rejects.toThrow(/only https/);
  });

  it('saves the monthly goal and the coffee price, and shows them back in the form', async () => {
    const { service } = await env();
    await service.update(admin, {
      description: '',
      monthlyCosts: '',
      linksText: '',
      goalText: ' 20,5 eur ',
      coffeeText: '3',
    });
    expect(await service.get()).toMatchObject({ monthlyGoal: '20.50 EUR', coffeePrice: '3.00' });
    const [row] = await db.select().from(donationsPanel);
    expect(row).toMatchObject({ monthlyGoal: '20.50', goalCurrency: 'EUR', coffeePrice: '3.00' });
  });

  it('clears the goal and the coffee price when the fields are emptied', async () => {
    const { service } = await env();
    const base = { description: '', monthlyCosts: '', linksText: '' };
    await service.update(admin, { ...base, goalText: '20 EUR', coffeeText: '3' });
    await service.update(admin, { ...base, goalText: '', coffeeText: '' });
    expect(await service.get()).toMatchObject({ monthlyGoal: '', coffeePrice: '' });
    const [row] = await db.select().from(donationsPanel);
    expect(row).toMatchObject({ monthlyGoal: null, goalCurrency: null, coffeePrice: null });
  });

  it('refuses a goal or a coffee price it cannot read, and saves nothing', async () => {
    const { service } = await env();
    const before = await service.get();
    const bad = service.update(admin, {
      description: 'changed',
      monthlyCosts: '',
      linksText: '',
      goalText: 'twenty',
      coffeeText: '0.1',
    });
    await expect(bad).rejects.toBeInstanceOf(UserFacingError);
    await expect(bad).rejects.toThrow(
      structureStrings.donationsFieldsInvalid(
        [structureStrings.goalFormat, structureStrings.coffeeRange].join('\n'),
      ),
    );
    expect(await service.get()).toEqual(before);
  });
});
