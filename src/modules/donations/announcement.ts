import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import type { MessagePayloadLike } from '../../core/gateway/types.ts';
import { cutText, plain } from '../../core/text.ts';
import type { DonationRow } from './donationRepo.ts';
import type { DonationGifOptions } from './gif/options.ts';
import { goalCrossTime } from './gif/scene.ts';
import { percent, type GoalProgress } from './goal.ts';
import { donationsStrings as s } from './strings.ts';

export const GIF_NAME = 'donation.gif';
export const MAX_NAME_CHARS = 64;
export const MAX_MESSAGE_CHARS = 500;
/** discord.js refuses an embed title longer than this many UTF-16 code units. */
export const MAX_TITLE_UNITS = 256;
const COLOR = 0xff8a3d;
const COLOR_GOAL_REACHED = 0xffc23d;

export type AnnouncementKind = 'donation' | 'subscription';

/** Everything the announcement shows, already decided. */
export interface AnnouncementFacts {
  kind: AnnouncementKind;
  /** Display-ready: plain text, cut, or the anonymous name. */
  name: string;
  /** The donor's raw message (public donations only); quoted by the builder. */
  message: string | null;
  coffees: number | null;
  goal: GoalProgress | null;
  tierName: string | null;
  isTest: boolean;
  at: Date;
}

/** One-off donations and the first payment of a subscription are announced; renewals, shop and commissions are not. */
export function announcementKind(
  row: Pick<DonationRow, 'type' | 'isFirstSubscriptionPayment'>,
): AnnouncementKind | null {
  if (row.type === 'Donation') return 'donation';
  if (row.type === 'Subscription' && row.isFirstSubscriptionPayment) return 'subscription';
  return null;
}

/** The Ko-fi name of a public donation, cut, as written (no escape: each place escapes for itself); null otherwise. */
export function publicName(row: Pick<DonationRow, 'isPublic' | 'fromName'>): string | null {
  const name = row.isPublic ? (row.fromName?.trim() ?? '') : '';
  return name.length > 0 ? cutText(name, MAX_NAME_CHARS) : null;
}

/** The donor as shown on Discord: the Ko-fi name only for a public donation, as plain text. */
export function displayName(row: Pick<DonationRow, 'isPublic' | 'fromName'>): string {
  const name = publicName(row);
  return name === null ? s.anonymous : plain(name);
}

/** The donor's message as a block quote: cut, plain text, every line behind "> ". */
export function quoteMessage(message: string): string {
  return plain(cutText(message.trim(), MAX_MESSAGE_CHARS))
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

/**
 * Cut to `max` UTF-16 code units (what discord.js counts), ending with "…". Never splits a surrogate pair, and
 * never leaves a lone escaping backslash at the end.
 */
function clipUnits(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 0) return '';
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > max - 1) break;
    out += ch;
  }
  const slashes = out.length - out.replace(/\\+$/, '').length;
  return `${slashes % 2 === 1 ? out.slice(0, -1) : out}…`;
}

/** The embed title, within discord.js's limit: the tier is shortened first, then the name; the fixed text never. */
export function announcementTitle(f: AnnouncementFacts): string {
  const make = (name: string, tier: string | null) =>
    f.kind === 'subscription'
      ? s.titleSubscription(name, tier)
      : f.coffees === null
        ? s.titleSupported(name)
        : s.titleCoffees(name, f.coffees);
  let name = f.name;
  let tier = f.kind === 'subscription' && f.tierName !== null ? plain(f.tierName) : null;
  if (make(name, tier).length <= MAX_TITLE_UNITS) return make(name, tier);
  if (tier !== null) {
    // The tier shows as " (…)": three more units around it.
    const room = MAX_TITLE_UNITS - make(name, null).length - 3;
    tier = room >= 1 ? clipUnits(tier, room) : null;
    if (make(name, tier).length <= MAX_TITLE_UNITS) return make(name, tier);
  }
  name = clipUnits(name, MAX_TITLE_UNITS - make('', tier).length);
  return make(name, tier);
}

export function buildAnnouncement(
  f: AnnouncementFacts,
  opts: { gif: Uint8Array | null; kofiUrl: string | null },
): MessagePayloadLike {
  const reached = f.goal !== null && f.goal.after >= 1;
  const embed = new EmbedBuilder()
    .setColor(reached ? COLOR_GOAL_REACHED : COLOR)
    .setTitle(announcementTitle(f))
    .setFooter({ text: f.isTest ? s.testFooter : s.footer })
    .setTimestamp(f.at);
  if (f.message !== null) embed.setDescription(quoteMessage(f.message));
  // The goal in words: the GIF shows it as a bar, and the GIF may be missing or not playing.
  if (f.goal !== null) {
    embed.addFields({
      name: s.goalField,
      value: s.goalValue(
        percent(f.goal.before),
        percent(f.goal.after),
        goalReached(f.goal.before, f.goal.after),
      ),
    });
  }
  const payload: MessagePayloadLike = { embeds: [embed], allowedMentions: { parse: [] } };
  if (opts.gif !== null) {
    embed.setImage(`attachment://${GIF_NAME}`);
    payload.files = [
      new AttachmentBuilder(Buffer.from(opts.gif), { name: GIF_NAME, description: gifAlt(gifOptions(f)) }),
    ];
  }
  if (opts.kofiUrl !== null) {
    payload.components = [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(s.supportButton).setURL(opts.kofiUrl),
      ),
    ];
  }
  return payload;
}

/** The month crosses the goal with this payment: the GIF swaps its title to GOAL REACHED! (goalCrossTime). */
function goalReached(from: number, to: number): boolean {
  return goalCrossTime(from, to) !== null;
}

/** The numbers as the GIF draws them: at most 999 mugs and 999%. */
const MAX_SHOWN = 999;

/** The alt text of the GIF on Discord: its title, its mugs and its goal bar, in words. */
export function gifAlt(o: DonationGifOptions): string {
  const shown = (fraction: number) => Math.min(MAX_SHOWN, percent(fraction));
  return s.gifAlt({
    subscription: o.kind === 'subscription',
    mugs: Math.min(Math.max(1, Math.round(o.coffees)), MAX_SHOWN),
    goal:
      o.goalFrom === null || o.goalTo === null
        ? null
        : { from: shown(o.goalFrom), to: shown(o.goalTo), reached: goalReached(o.goalFrom, o.goalTo) },
  });
}

export function gifOptions(f: AnnouncementFacts): DonationGifOptions {
  return {
    kind: f.kind,
    coffees: f.coffees ?? 1,
    goalFrom: f.goal?.before ?? null,
    goalTo: f.goal?.after ?? null,
  };
}

/** The staff line in #bot-log: exact amount, name only for a public donation. */
export function botLogLine(row: DonationRow, month: string | null, announced: boolean): string {
  return s.botLogLine({
    type: plain(row.type),
    amount: row.amount,
    currency: row.currency,
    from: row.isPublic && row.fromName !== null ? displayName(row) : null,
    month,
    announced,
  });
}
