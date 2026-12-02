import { EmbedBuilder } from 'discord.js';
import type { EphemeralPayload } from '../../core/interactions/respond.ts';
import type { MessagePayloadLike } from '../../core/gateway/types.ts';
import { translateStrings as s } from './strings.ts';
import type { TranslateOutcome } from './types.ts';

const TRANSLATE_COLOR = 0x3498db;
/** The longest description of an embed. */
export const EMBED_TEXT_MAX = 4096;

/**
 * The translation as shown: the author's formatting stays (the model keeps it), masked links do not, because they
 * hide where a link goes and the bot would show them under its name. Every backslash is doubled, then every `[`
 * gets one: each `[` ends up behind an odd number of backslashes, which Discord's markdown reads as an escaped
 * `[`, so no `[…](…)` can open a link, wherever it is on a line and whatever comes before it. Code spans and
 * blocks are escaped too, so the escape does not depend on where code starts or ends; there a `\` or a `[` shows
 * with its backslash. Mentions stay as written: in an embed, and with `parse: []`, they never ping.
 */
export function shownText(text: string): string {
  const safe = text.replaceAll('\\', '\\\\').replaceAll('[', '\\[');
  return safe.length > EMBED_TEXT_MAX ? `${safe.slice(0, EMBED_TEXT_MAX - 1)}…` : safe;
}

function translationEmbed(text: string, footer: string): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(TRANSLATE_COLOR)
    .setDescription(shownText(text))
    .setFooter({ text: footer });
}

/** The language the model named, for the footer: one line of at most 40 characters. */
function sourceName(language: string): string {
  return language.replace(/\s+/g, ' ').trim().slice(0, 40) || '?';
}

/** What the user sees for an outcome without a translation. */
export function outcomeText(outcome: TranslateOutcome, targetLanguage: string, perHour: number): string {
  switch (outcome.kind) {
    case 'translated':
      return '';
    case 'nothing':
      return s.nothing;
    case 'already':
      return s.already(targetLanguage);
    case 'refused':
    case 'failed':
      return s.refused;
    case 'too_long':
      return s.tooLong;
    case 'limited':
      return s.limited(perHour);
    case 'budget':
      return s.budget;
    case 'unavailable':
      return s.unavailable;
  }
}

/** The private answer of the message menu and of /translate. */
export function privateReply(
  outcome: TranslateOutcome,
  targetLanguage: string,
  perHour: number,
): EphemeralPayload {
  if (outcome.kind !== 'translated') return { content: outcomeText(outcome, targetLanguage, perHour) };
  const footer = s.footer(sourceName(outcome.sourceLanguage), targetLanguage);
  return { embeds: [translationEmbed(outcome.text, footer)] };
}

/** The public reply to a flag: pings nobody, not even the author of the message. */
export function publicReply(
  outcome: Extract<TranslateOutcome, { kind: 'translated' }>,
  targetLanguage: string,
  ttlMinutes: number,
): MessagePayloadLike {
  const footer = s.publicFooter(sourceName(outcome.sourceLanguage), targetLanguage, ttlMinutes);
  return {
    embeds: [translationEmbed(outcome.text, footer)],
    allowedMentions: { parse: [], repliedUser: false },
  };
}
