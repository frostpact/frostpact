import { Locale } from 'discord.js';

/**
 * The language of each Discord client language (`interaction.locale`), by its English name: the name the model
 * reads and the cache key. A Record over the whole enum: a new Discord language fails the typecheck until it is
 * named here.
 */
export const LOCALE_LANGUAGES: Record<Locale, string> = {
  [Locale.Indonesian]: 'Indonesian',
  [Locale.EnglishUS]: 'English',
  [Locale.EnglishGB]: 'English',
  [Locale.Bulgarian]: 'Bulgarian',
  [Locale.ChineseCN]: 'Simplified Chinese',
  [Locale.ChineseTW]: 'Traditional Chinese',
  [Locale.Croatian]: 'Croatian',
  [Locale.Czech]: 'Czech',
  [Locale.Danish]: 'Danish',
  [Locale.Dutch]: 'Dutch',
  [Locale.Finnish]: 'Finnish',
  [Locale.French]: 'French',
  [Locale.German]: 'German',
  [Locale.Greek]: 'Greek',
  [Locale.Hindi]: 'Hindi',
  [Locale.Hungarian]: 'Hungarian',
  [Locale.Italian]: 'Italian',
  [Locale.Japanese]: 'Japanese',
  [Locale.Korean]: 'Korean',
  [Locale.Lithuanian]: 'Lithuanian',
  [Locale.Norwegian]: 'Norwegian',
  [Locale.Polish]: 'Polish',
  [Locale.PortugueseBR]: 'Brazilian Portuguese',
  [Locale.Romanian]: 'Romanian',
  [Locale.Russian]: 'Russian',
  [Locale.SpanishES]: 'Spanish',
  [Locale.SpanishLATAM]: 'Latin American Spanish',
  [Locale.Swedish]: 'Swedish',
  [Locale.Thai]: 'Thai',
  [Locale.Turkish]: 'Turkish',
  [Locale.Ukrainian]: 'Ukrainian',
  [Locale.Vietnamese]: 'Vietnamese',
};

/** The language of a Discord client; English for a locale Discord adds before this file knows it. */
export function languageForLocale(locale: string): string {
  return (LOCALE_LANGUAGES as Record<string, string>)[locale] ?? 'English';
}

/** The choices of `/translate to:` (Discord shows at most 25); without `to` it is the user's own language. */
export const COMMAND_LANGUAGES: readonly string[] = [
  'English',
  'Italian',
  'French',
  'German',
  'Spanish',
  'Brazilian Portuguese',
  'European Portuguese',
  'Russian',
  'Ukrainian',
  'Polish',
  'Turkish',
  'Dutch',
  'Swedish',
  'Romanian',
  'Hungarian',
  'Greek',
  'Czech',
  'Arabic',
  'Japanese',
  'Korean',
  'Simplified Chinese',
  'Traditional Chinese',
  'Thai',
  'Vietnamese',
  'Indonesian',
];
