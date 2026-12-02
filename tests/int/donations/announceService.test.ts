import type { EmbedBuilder } from 'discord.js';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { donations, donationsPanel } from '../../../src/core/db/schema.ts';
import type { SetupService } from '../../../src/modules/structure/setupService.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import {
  AnnounceService,
  registerAnnounceJob,
  type GifRenderer,
} from '../../../src/modules/donations/announceService.ts';
import { DonationRepo } from '../../../src/modules/donations/donationRepo.ts';
import type { DonationGifOptions } from '../../../src/modules/donations/gif/options.ts';
import type { KofiDonation } from '../../../src/modules/donations/kofi.ts';
import { donationsStrings as s } from '../../../src/modules/donations/strings.ts';
import { kofiDonation } from '../../fakes/kofi.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { structureEnv } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const now = new Date('2026-11-24T10:00:05Z');
const GIF = new Uint8Array([71, 73, 70, 56, 57, 97]);

async function env(opts: { renderGif?: GifRenderer; setup?: Pick<SetupService, 'channelId'> } = {}) {
  const e = await structureEnv(db, { alliances: [{ tag: 'ELM', kind: 'main' }] });
  const scheduler = new Scheduler(db, e.logger);
  const repo = new DonationRepo(db, scheduler);
  const drawn: DonationGifOptions[] = [];
  const service = new AnnounceService({
    repo,
    gateway: () => e.gw,
    setup: opts.setup ?? e.setup,
    audit: e.audit,
    logger: e.logger,
    renderGif:
      opts.renderGif ??
      (async (o) => {
        drawn.push(o);
        return GIF;
      }),
  });
  registerAnnounceJob(scheduler, service);
  const supporters = (await e.setup.channelId('supporters', null)) ?? '';
  const botLog = (await e.setup.channelId('bot-log', null)) ?? '';
  const botLogBefore = e.gw.messagesIn(botLog).length;
  /** A donation arrives and its job runs. */
  const receive = async (over: Partial<KofiDonation> = {}) => {
    await repo.insertNew(kofiDonation(over), now);
    await scheduler.tick(now);
  };
  const row = async (messageId = 'msg-1') => {
    const [r] = await db.select().from(donations).where(eq(donations.messageId, messageId));
    if (!r) throw new Error(`donation ${messageId} not saved`);
    return r;
  };
  const embeds = (channelId: string) =>
    e.gw.messagesIn(channelId).map((m) => (m.embeds?.[0] as EmbedBuilder | undefined)?.data);
  const botLogPosts = () => e.gw.messagesIn(botLog).slice(botLogBefore);
  return { ...e, scheduler, repo, service, drawn, supporters, botLog, receive, row, embeds, botLogPosts };
}

async function setGoal(goal: string | null, currency: string | null, coffee: string | null) {
  await db
    .insert(donationsPanel)
    .values({
      id: 1,
      links: [{ label: 'Ko-fi', url: 'https://ko-fi.com/example' }],
      monthlyGoal: goal,
      goalCurrency: currency,
      coffeePrice: coffee,
    })
    .onConflictDoUpdate({
      target: donationsPanel.id,
      set: { monthlyGoal: goal, goalCurrency: currency, coffeePrice: coffee },
    });
}

describe('AnnounceService', () => {
  it('posts a public donation in #supporters with the GIF and gives the staff the exact amount', async () => {
    const e = await env();
    await setGoal('20.00', 'EUR', '3.00');
    await e.receive({ messageId: 'prev', amount: '9.00', kofiAt: new Date('2026-11-20T10:00:00Z') });
    await e.receive();
    const last = e.embeds(e.supporters).at(-1);
    expect(last?.title).toBe('☕ Frosty Jo bought 1 coffee!');
    expect(last?.description).toBe('> Keep the servers warm, chiefs!');
    expect(last?.image?.url).toBe('attachment://donation.gif');
    expect(
      e.gw
        .messagesIn(e.supporters)
        .at(-1)
        ?.files?.map((f) => f.name),
    ).toEqual(['donation.gif']);
    expect(e.drawn.at(-1)).toEqual({ kind: 'donation', coffees: 1, goalFrom: 0.45, goalTo: 0.6 });
    expect(await e.row()).toMatchObject({
      announcedAt: now,
      discordMessageId: expect.any(String) as unknown,
    });
    expect(e.posted).toContain(
      '☕ Ko-fi Donation: 3.00 EUR, public, from Frosty Jo · month at 60% of 20.00 EUR · posted in #supporters',
    );
  });

  it('announces a Ko-fi message with a typed <@uuid>: #supporters shows it without the uuid', async () => {
    const e = await env();
    await e.receive({ message: `see <@${testIdentity('ghost')}> please` });
    expect(e.embeds(e.supporters).at(-1)?.description).toBe('> see <@…> please');
    expect(await e.row()).toMatchObject({ announcedAt: now });
  });

  it('hides the donor of a private donation', async () => {
    const e = await env();
    await e.receive({ isPublic: false, fromName: null, message: null });
    const last = e.embeds(e.supporters).at(-1);
    expect(last?.title).toBe(`☕ ${s.anonymous} supported the server!`);
    expect(last?.description).toBeUndefined();
    expect(e.posted).toContain(
      '☕ Ko-fi Donation: 3.00 EUR, private · no monthly goal · posted in #supporters',
    );
  });

  it('posts a Ko-fi test in #bot-log only, shown as if it counted but never counted', async () => {
    const e = await env();
    await setGoal('20.00', 'EUR', '3.00');
    await e.receive({ messageId: 'prev', amount: '9.00', kofiAt: new Date('2026-11-20T10:00:00Z') });
    await e.receive({ messageId: 'test', isTest: true, kofiAt: new Date('2026-11-21T10:00:00Z') });
    expect(e.embeds(e.supporters)).toHaveLength(1);
    const test = e.botLogPosts().map((m) => (m.embeds?.[0] as EmbedBuilder | undefined)?.data);
    expect(test.at(-1)?.footer?.text).toBe(s.testFooter);
    expect(e.drawn.at(-1)).toMatchObject({ goalFrom: 0.45, goalTo: 0.6 });
    await e.receive({ messageId: 'real', kofiAt: new Date('2026-11-22T10:00:00Z') });
    expect(e.drawn.at(-1)).toMatchObject({ goalFrom: 0.45, goalTo: 0.6 });
  });

  it('does not announce a subscription renewal or a shop order, but tells the staff', async () => {
    const e = await env();
    await e.receive({ messageId: 'renewal', type: 'Subscription', isSubscriptionPayment: true });
    await e.receive({ messageId: 'shop', type: 'Shop Order' });
    expect(e.embeds(e.supporters)).toHaveLength(0);
    expect((await e.row('renewal')).announcedAt).toEqual(now);
    expect(e.posted).toContain(
      '☕ Ko-fi Shop Order: 3.00 EUR, public, from Frosty Jo · no monthly goal · not announced',
    );
  });

  it('announces the first payment of a subscription with its tier', async () => {
    const e = await env();
    await e.receive({
      type: 'Subscription',
      isSubscriptionPayment: true,
      isFirstSubscriptionPayment: true,
      tierName: 'Furnace keeper',
    });
    expect(e.embeds(e.supporters).at(-1)?.title).toBe(
      '⭐ Frosty Jo became a monthly supporter! (Furnace keeper)',
    );
    expect(e.drawn.at(-1)?.kind).toBe('subscription');
  });

  it('posts without the GIF when drawing fails', async () => {
    const e = await env({
      renderGif: async () => {
        throw new Error('canvas broke');
      },
    });
    await e.receive();
    expect(e.gw.messagesIn(e.supporters).at(-1)?.files).toBeUndefined();
    expect((await e.row()).announcedAt).toEqual(now);
  });

  it('fails the attempt when Discord refuses, then posts once', async () => {
    const e = await env();
    await e.repo.insertNew(kofiDonation(), now);
    const { id } = await e.row();
    e.gw.failOn = 'sendMessage';
    await expect(e.service.announce({ donationId: id }, now)).rejects.toThrow();
    expect((await e.row()).announcedAt).toBeNull();
    await e.service.announce({ donationId: id }, now);
    await e.service.announce({ donationId: id }, now);
    expect(e.gw.messagesIn(e.supporters)).toHaveLength(1);
  });

  it('tells #bot-log and keeps the donation when #supporters is missing', async () => {
    const e = await env({ setup: { channelId: async () => null } });
    await e.receive();
    expect(e.posted).toContain(s.supportersMissing);
    expect(e.posted).toContain(
      '☕ Ko-fi Donation: 3.00 EUR, public, from Frosty Jo · no monthly goal · not announced',
    );
    expect((await e.row()).announcedAt).toBeNull();
  });

  it('does nothing for a donation that does not exist', async () => {
    const e = await env();
    await e.service.announce({ donationId: 999 }, now);
    expect(e.gw.messagesIn(e.supporters)).toHaveLength(0);
  });
});
