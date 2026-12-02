import { escapeMarkdown } from 'discord.js';

/**
 * Markdown that works only at the start of a line, after spaces or tabs: headings, bulleted lists, block quotes
 * (`>`, `>>>`) and subtext (`-#`). escapeMarkdown has no option for quotes and subtext, and its options for the
 * others see only spaces.
 */
const LINE_START = /^([ \t]*)(#{1,3}[ \t]|-#[ \t]|[*-][ \t]|>{1,3}[ \t])/gm;
/** A numbered list: the dot after the number gets the backslash, as escapeMarkdown does it. */
const NUMBERED = /^([ \t]*\d+)\./gm;

/**
 * User and game text shown on Discord: no markdown, no masked links. Stored raw in the database.
 *
 * The masked-link option of escapeMarkdown escapes only the first `[` of a line, so a second link on the line
 * stays active: the option is off and every `[` gets a backslash instead. escapeMarkdown doubles each typed
 * backslash and puts its own only before the characters it escapes (`*`, `_`, `~`, `|`, a backtick), so each
 * `[` ends up behind an odd number of backslashes and shows as a plain `[`.
 *
 * Markdown that works only at the start of a line (headings, lists, block quotes, subtext), also after a tab,
 * gets a backslash there too, so a typed line looks the same as a plain one.
 */
export function plain(text: string): string {
  return escapeMarkdown(text, { maskedLink: false })
    .replaceAll('[', '\\[')
    .replaceAll(LINE_START, '$1\\$2')
    .replaceAll(NUMBERED, '$1\\.');
}

export function messageLink(guildId: string, channelId: string, messageId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * Cut to `max` characters (grapheme clusters, so an emoji with a joiner or a skin tone and a flag are never split),
 * ending with "…" counted in the `max`.
 */
export function cutText(text: string, max: number): string {
  // A text of at most `max` code units cannot hold more than `max` graphemes: no need to segment it.
  if (text.length <= max) return text;
  const chars = Array.from(GRAPHEMES.segment(text), (g) => g.segment);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}
