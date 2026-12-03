import type { EmbedBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  announcementKind,
  announcementTitle,
  botLogLine,
  buildAnnouncement,
  displayName,
  gifAlt,
  gifOptions,
  GIF_NAME,
  publicName,
  quoteMessage,
  type AnnouncementFacts,
} from '../../../src/modules/donations/announcement.ts';
import { isKofiUrl, type DonationRow } from '../../../src/modules/donations/donationRepo.ts';
import { donationsStrings as s } from '../../../src/modules/donations/strings.ts';

const facts = (over: Partial<AnnouncementFacts> = {}): AnnouncementFacts => ({
  kind: 'donation',
  name: 'Frosty Jo',
  message: 'Keep the servers warm, chiefs!',
  coffees: 3,
  goal: { before: 0.45, after: 0.6 },
  tierName: null,
  isTest: false,
  at: new Date('2026-11-24T10:00:00Z'),
  ...over,
});

const row = (over: Partial<DonationRow> = {}): DonationRow => ({
  id: 1,
  messageId: 'msg-1',
  kofiTransactionId: 'tx-1',
  type: 'Donation',
  isPublic: true,
  fromName: 'Frosty Jo',
  message: 'Hi',
  amount: '3.00',
  currency: 'EUR',
  tierName: null,
  isSubscriptionPayment: false,
  isFirstSubscriptionPayment: false,
  isTest: false,
  kofiAt: new Date('2026-11-24T10:00:00Z'),
  receivedAt: new Date('2026-11-24T10:00:05Z'),
  announcedAt: null,
  discordMessageId: null,
  ...over,
});

const embedOf = (f: AnnouncementFacts, gif: Uint8Array | null = null, kofiUrl: string | null = null) => {
  const payload = buildAnnouncement(f, { gif, kofiUrl });
  return { payload, embed: (payload.embeds?.[0] as EmbedBuilder).data };
};

describe('announcementKind', () => {
  it('announces one-off donations and the first payment of a subscription only', () => {
    expect(announcementKind({ type: 'Donation', isFirstSubscriptionPayment: false })).toBe('donation');
    expect(announcementKind({ type: 'Subscription', isFirstSubscriptionPayment: true })).toBe('subscription');
    expect(announcementKind({ type: 'Subscription', isFirstSubscriptionPayment: false })).toBeNull();
    expect(announcementKind({ type: 'Shop Order', isFirstSubscriptionPayment: false })).toBeNull();
    expect(announcementKind({ type: 'Commission', isFirstSubscriptionPayment: false })).toBeNull();
    expect(announcementKind({ type: 'Something new', isFirstSubscriptionPayment: false })).toBeNull();
  });
});

describe('displayName and quoteMessage', () => {
  it('shows the name of a public donation as plain text, cut to 64 characters', () => {
    expect(displayName({ isPublic: true, fromName: '**Bold** _Jo_' })).toBe('\\*\\*Bold\\*\\* \\_Jo\\_');
    expect(Array.from(displayName({ isPublic: true, fromName: 'é'.repeat(100) }))).toHaveLength(64);
  });
  it('hides the donor of a private donation or one without a name', () => {
    expect(displayName({ isPublic: false, fromName: 'Frosty Jo' })).toBe(s.anonymous);
    expect(displayName({ isPublic: true, fromName: null })).toBe(s.anonymous);
    expect(displayName({ isPublic: true, fromName: '   ' })).toBe(s.anonymous);
  });
  it('quotes every line of the message as plain text, cut to 500 characters', () => {
    expect(quoteMessage('line one\n# not a heading\n[link](https://x.y)')).toBe(
      '> line one\n> \\# not a heading\n> \\[link](https://x.y)',
    );
    expect(Array.from(quoteMessage('z'.repeat(900)))).toHaveLength(502);
  });
});

describe('announcementTitle length', () => {
  const sub = (name: string, tierName: string | null) => facts({ kind: 'subscription', name, tierName });
  it('stays within the 256 characters Discord accepts, with a markdown-heavy name and tier', () => {
    const name = displayName({ isPublic: true, fromName: '*'.repeat(64) });
    const f = sub(name, '*'.repeat(100));
    expect(announcementTitle(f).length).toBeLessThanOrEqual(256);
    expect(() => buildAnnouncement(f, { gif: null, kofiUrl: null })).not.toThrow();
  });
  it('keeps the fixed text and the name, and shortens the tier first', () => {
    const t = announcementTitle(sub('Jo', '*'.repeat(100).replaceAll('*', '\\*')));
    expect(t.startsWith('⭐ Jo became a monthly supporter! (')).toBe(true);
    expect(t.endsWith('…)')).toBe(true);
    expect(t.length).toBeLessThanOrEqual(256);
  });
  it('never splits an emoji when it has to cut', () => {
    const f = sub('🔥'.repeat(64), '🔥'.repeat(100));
    const t = announcementTitle(f);
    expect(t.length).toBeLessThanOrEqual(256);
    expect(t).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    expect(() => buildAnnouncement(f, { gif: null, kofiUrl: null })).not.toThrow();
  });
  it('leaves a short title untouched', () => {
    expect(announcementTitle(sub('Jo', 'Keeper'))).toBe('⭐ Jo became a monthly supporter! (Keeper)');
  });
});

describe('buildAnnouncement', () => {
  it('builds the donation embed with the GIF, the Ko-fi button and no mentions', () => {
    const { payload, embed } = embedOf(facts(), new Uint8Array([71, 73, 70]), 'https://ko-fi.com/example');
    expect(embed.title).toBe('☕ Frosty Jo bought 3 coffees!');
    expect(embed.description).toBe('> Keep the servers warm, chiefs!');
    expect(embed.image?.url).toBe(`attachment://${GIF_NAME}`);
    expect(embed.footer?.text).toBe(s.footer);
    expect(embed.color).toBe(0xff8a3d);
    expect(embed.timestamp).toBe('2026-11-24T10:00:00.000Z');
    expect(payload.files?.map((f) => f.name)).toEqual([GIF_NAME]);
    // The GIF says in words what it shows: its alt text on Discord.
    expect(payload.files?.map((f) => f.description)).toEqual([
      'Thank you! 3 coffee mugs. Monthly goal bar from 45% to 60%.',
    ]);
    expect(payload.allowedMentions).toEqual({ parse: [] });
    const button = payload.components?.[0]?.components[0]?.toJSON() as { label?: string; url?: string };
    expect(button).toMatchObject({ label: s.supportButton, url: 'https://ko-fi.com/example' });
  });
  it('leaves out the GIF, the button and the description when there are none', () => {
    const { payload, embed } = embedOf(facts({ message: null }));
    expect(embed.image).toBeUndefined();
    expect(embed.description).toBeUndefined();
    expect(payload.files).toBeUndefined();
    expect(payload.components).toBeUndefined();
  });
  it('writes the title for one coffee, no coffee price and a first subscription payment', () => {
    expect(embedOf(facts({ coffees: 1 })).embed.title).toBe('☕ Frosty Jo bought 1 coffee!');
    expect(embedOf(facts({ coffees: null })).embed.title).toBe('☕ Frosty Jo supported the server!');
    expect(embedOf(facts({ kind: 'subscription', tierName: 'Furnace *keeper*' })).embed.title).toBe(
      '⭐ Frosty Jo became a monthly supporter! (Furnace \\*keeper\\*)',
    );
    expect(embedOf(facts({ kind: 'subscription' })).embed.title).toBe(
      '⭐ Frosty Jo became a monthly supporter!',
    );
  });
  it('says the monthly goal in a field, as the GIF shows it, and that it is reached', () => {
    expect(embedOf(facts()).embed.fields).toEqual([{ name: 'Monthly goal', value: '45% → 60%' }]);
    expect(embedOf(facts({ goal: { before: 0.85, after: 1.15 } })).embed.fields).toEqual([
      { name: 'Monthly goal', value: '85% → 115% · goal reached!' },
    ]);
    expect(embedOf(facts({ goal: { before: 1.2, after: 1.3 } })).embed.fields).toEqual([
      { name: 'Monthly goal', value: '120% → 130%' },
    ]);
    expect(embedOf(facts({ goal: null })).embed.fields).toBeUndefined();
  });
  it('turns gold when the month reaches the goal, and marks a test', () => {
    expect(embedOf(facts({ goal: { before: 0.85, after: 1.15 } })).embed.color).toBe(0xffc23d);
    expect(embedOf(facts({ goal: null })).embed.color).toBe(0xff8a3d);
    expect(embedOf(facts({ isTest: true })).embed.footer?.text).toBe(s.testFooter);
  });
});

describe('gifAlt', () => {
  it('says what the GIF shows: the title, the mugs and the goal bar', () => {
    expect(gifAlt(gifOptions(facts()))).toBe('Thank you! 3 coffee mugs. Monthly goal bar from 45% to 60%.');
    expect(gifAlt(gifOptions(facts({ coffees: null, goal: null })))).toBe('Thank you! A coffee mug.');
    expect(gifAlt(gifOptions(facts({ coffees: 12, goal: null })))).toBe('Thank you! 12 coffee mugs.');
    expect(gifAlt(gifOptions(facts({ kind: 'subscription', goal: { before: 0.85, after: 1.15 } })))).toBe(
      'New monthly supporter: a coffee mug and a star. Monthly goal bar from 85% to 115%: goal reached!',
    );
  });
  it('stays short, within the 1024 characters Discord accepts', () => {
    const long = gifAlt(gifOptions(facts({ coffees: 5000, goal: { before: 40, after: 99 } })));
    expect(long).toBe('Thank you! 999 coffee mugs. Monthly goal bar from 999% to 999%.');
    expect(long.length).toBeLessThanOrEqual(1024);
  });
});

describe('gifOptions and botLogLine', () => {
  it('passes kind, coffees and goal to the GIF, one mug without a coffee price', () => {
    expect(gifOptions(facts())).toEqual({ kind: 'donation', coffees: 3, goalFrom: 0.45, goalTo: 0.6 });
    expect(gifOptions(facts({ coffees: null, goal: null }))).toEqual({
      kind: 'donation',
      coffees: 1,
      goalFrom: null,
      goalTo: null,
    });
  });
  it('writes the #bot-log line with the exact amount and the name only when public', () => {
    expect(botLogLine(row(), 'month at 60% of 20.00 EUR', true)).toBe(
      '☕ Ko-fi Donation: 3.00 EUR, public, from Frosty Jo · month at 60% of 20.00 EUR · posted in #supporters',
    );
    expect(botLogLine(row({ isPublic: false, fromName: null, type: 'Shop Order' }), null, false)).toBe(
      '☕ Ko-fi Shop Order: 3.00 EUR, private · no monthly goal · not announced',
    );
  });
});

describe('publicName', () => {
  it('is the raw cut Ko-fi name of a public donation, null otherwise', () => {
    expect(publicName({ isPublic: true, fromName: ' **Jo** ' })).toBe('**Jo**');
    expect(Array.from(publicName({ isPublic: true, fromName: 'é'.repeat(100) }) ?? '')).toHaveLength(64);
    expect(publicName({ isPublic: false, fromName: 'Jo' })).toBeNull();
    expect(publicName({ isPublic: true, fromName: null })).toBeNull();
    expect(publicName({ isPublic: true, fromName: '  ' })).toBeNull();
  });
});

describe('isKofiUrl', () => {
  it('knows the Ko-fi hosts and does not throw on a malformed URL', () => {
    expect(isKofiUrl('https://ko-fi.com/example')).toBe(true);
    expect(isKofiUrl('https://www.ko-fi.com/example')).toBe(true);
    expect(isKofiUrl('https://paypal.me/example')).toBe(false);
    expect(isKofiUrl('not a url')).toBe(false);
    expect(isKofiUrl('')).toBe(false);
  });
});
