import type { PortalAttachment, PortalNames } from '@api/portal';
import type { PortalLanguage } from '@portal/i18n';
import { relativeTime } from './present';

/** The channels by category, in the order the server gave (a category sits where its first channel is). */
export function groupChannels<T extends { category: { id: string; name: string } | null }>(
  channels: readonly T[],
): { category: { id: string; name: string } | null; channels: T[] }[] {
  const groups: { category: { id: string; name: string } | null; channels: T[] }[] = [];
  for (const channel of channels) {
    const key = channel.category?.id ?? null;
    let group = groups.find((g) => (g.category?.id ?? null) === key);
    if (!group) {
      group = { category: channel.category, channels: [] };
      groups.push(group);
    }
    group.channels.push(channel);
  }
  return groups;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${Number(value.toFixed(1))} ${units[unit]}`;
}

/** The text alternative of an image of the chat: the alt text written on Discord, else the name of the file. */
export const attachmentAlt = (a: Pick<PortalAttachment, 'alt' | 'name'>): string => a.alt?.trim() || a.name;

/** Media come only through the proxy of the bot: one path of this origin, never a full or protocol-relative URL. */
export const isMediaUrl = (url: string | null | undefined): url is string =>
  typeof url === 'string' && url.startsWith('/media/') && !url.startsWith('//');

/** A link from a message card: http(s) only. */
export function isHttpUrl(url: string | null | undefined): url is string {
  if (typeof url !== 'string') return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** The color of an embed (an integer of 24 bits) as CSS, or null. */
export function embedColor(color: number | null): string | null {
  if (color === null || !Number.isInteger(color) || color < 0 || color > 0xffffff) return null;
  return `#${color.toString(16).padStart(6, '0')}`;
}

/** The `@text` before the caret that a person is typing (a mention needs a start of text, a space or `(` before). */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = /(?:^|[\s(])@([^\s@]{0,32})$/.exec(text.slice(0, caret));
  if (!m) return null;
  const query = m[1]!;
  return { start: caret - query.length - 1, query };
}

/**
 * The `@` closed with Escape (its position, or null): it stays closed while the person goes on writing the same
 * mention; a new `@`, or none, opens the list again.
 */
export function keepClosed(closedAt: number | null, text: string, caret: number): number | null {
  if (closedAt === null) return null;
  return mentionQuery(text, caret)?.start === closedAt ? closedAt : null;
}

/** Replaces the `@query` (from the `@` to the caret) with `@label ` and puts the caret after it. */
export function applyMention(
  text: string,
  start: number,
  caret: number,
  label: string,
): { text: string; caret: number } {
  const insert = `@${label} `;
  return { text: text.slice(0, start) + insert + text.slice(caret), caret: start + insert.length };
}

/** A message to edit: the mentions of people we know the name of become `@Name` again, with the token to send back. */
export function contentToDraft(
  content: string,
  names: PortalNames,
): { text: string; chosen: { label: string; token: string }[] } {
  const chosen: { label: string; token: string }[] = [];
  const text = content.replaceAll(/<@!?(\d{17,20})>/g, (whole, id: string) => {
    const label = names.users[id];
    if (label === undefined) return whole;
    const token = `<@${id}>`;
    if (!chosen.some((c) => c.token === token)) chosen.push({ label, token });
    return `@${label}`;
  });
  return { text, chosen };
}

const TIME_STYLE: Record<string, Intl.DateTimeFormatOptions> = {
  t: { timeStyle: 'short' },
  T: { timeStyle: 'medium' },
  d: { dateStyle: 'short' },
  D: { dateStyle: 'long' },
  f: { dateStyle: 'long', timeStyle: 'short' },
  F: { dateStyle: 'full', timeStyle: 'short' },
};

/**
 * The text of a `<t:…>` of Discord in the language of the person. A date `Intl` cannot write (or one out of the range
 * of `Date`) keeps the raw text of the message and no `dateTime`: a message must never break the page.
 */
export function mdTime(
  at: number,
  style: string,
  lang: PortalLanguage,
  now: Date,
  raw: string,
): { iso: string | null; text: string } {
  try {
    const date = new Date(at * 1000);
    const iso = date.toISOString();
    const text =
      style === 'R'
        ? relativeTime(iso, now, lang)
        : new Intl.DateTimeFormat(lang, TIME_STYLE[style] ?? TIME_STYLE.f).format(date);
    return { iso, text };
  } catch {
    return { iso: null, text: raw };
  }
}
