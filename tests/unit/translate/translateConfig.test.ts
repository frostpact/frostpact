import { Locale } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  COMMAND_LANGUAGES,
  LOCALE_LANGUAGES,
  languageForLocale,
} from '../../../src/modules/translate/languages.ts';
import {
  LANGUAGE_NAME,
  loadTranslateConfig,
  parseTranslateConfig,
} from '../../../src/modules/translate/translateConfig.ts';

describe('translate config', () => {
  it('reads the shipped file: flags to languages and the game glossary', () => {
    const config = loadTranslateConfig('config');
    expect(config.flags.get('🇮🇹')).toBe('Italian');
    expect(config.flags.get('🇧🇷')).toBe('Brazilian Portuguese');
    expect(config.flags.get('🇬🇧')).toBe(config.flags.get('🇺🇸'));
    expect(config.glossary.map((g) => g.term)).toEqual(
      expect.arrayContaining(['R1', 'R4', 'R5', 'SvS', 'KvK', 'FC', 'rally', 'NAP', 'farm']),
    );
    expect(config.glossary.find((g) => g.term === 'SvS')?.meaning).toBe('State vs State war event');
  });

  it('names the flags of the shipped file like the Discord languages, so they share the cache', () => {
    const config = loadTranslateConfig('config');
    const discord = new Set(Object.values(LOCALE_LANGUAGES));
    const flagged = new Set(config.flags.values());
    for (const language of discord) expect(flagged.has(language), language).toBe(true);
  });

  it('rejects a broken file with the reason', () => {
    const ok = 'version: 1\nflags:\n  "🇮🇹": Italian\nglossary: []\n';
    expect(parseTranslateConfig(ok).flags.size).toBe(1);
    expect(() => parseTranslateConfig('version: 1\nflags:\n  it: Italian\nglossary: []\n')).toThrow(
      /flags\.it: Invalid key in record/,
    );
    expect(() => parseTranslateConfig('version: 1\nflags:\n  "🇮🇹": italiano!\nglossary: []\n')).toThrow(
      /English names/,
    );
    expect(() => parseTranslateConfig('version: 1\nflags: {}\nglossary: []\n')).toThrow(/at least one flag/);
    expect(() =>
      parseTranslateConfig(
        `${ok.replace('glossary: []', 'glossary:\n  - { term: SvS }\n  - { term: svs }')}`,
      ),
    ).toThrow(/"svs" is listed twice/);
    expect(() => parseTranslateConfig('flags: [')).toThrow(/Invalid translate config/);
  });

  it('rejects a version other than 1, unknown keys, too many or too long terms, and a missing glossary', () => {
    const ok = 'version: 1\nflags:\n  "🇮🇹": Italian\nglossary: []\n';
    const withGlossary = (lines: string[]) => ok.replace('glossary: []', `glossary:\n${lines.join('\n')}`);
    const terms = (n: number) => Array.from({ length: n }, (_, i) => `  - { term: T${i} }`);
    expect(() => parseTranslateConfig(ok.replace('version: 1', 'version: 2'))).toThrow(
      /version: Invalid input: expected 1/,
    );
    expect(() => parseTranslateConfig(`${ok}colors: red\n`)).toThrow(/Unrecognized key: "colors"/);
    expect(() => parseTranslateConfig(withGlossary(['  - { term: SvS, colour: red }']))).toThrow(
      /glossary\.0: Unrecognized key: "colour"/,
    );
    expect(parseTranslateConfig(withGlossary(terms(60))).glossary).toHaveLength(60);
    expect(() => parseTranslateConfig(withGlossary(terms(61)))).toThrow(
      /glossary: Too big: expected array to have <=60 items/,
    );
    expect(parseTranslateConfig(withGlossary([`  - { term: ${'x'.repeat(40)} }`])).glossary).toHaveLength(1);
    expect(() => parseTranslateConfig(withGlossary([`  - { term: ${'x'.repeat(41)} }`]))).toThrow(
      /glossary\.0\.term: Too big/,
    );
    expect(() =>
      parseTranslateConfig(withGlossary([`  - { term: SvS, meaning: ${'x'.repeat(101)} }`])),
    ).toThrow(/glossary\.0\.meaning: Too big/);
    expect(() => parseTranslateConfig('version: 1\nflags:\n  "🇮🇹": Italian\n')).toThrow(
      /glossary: Invalid input: expected array, received undefined/,
    );
  });

  it('accepts subdivision flags such as England', () => {
    const config = parseTranslateConfig('version: 1\nflags:\n  "🏴󠁧󠁢󠁥󠁮󠁧󠁿": English\nglossary: []\n');
    expect([...config.flags]).toEqual([['🏴󠁧󠁢󠁥󠁮󠁧󠁿', 'English']]);
  });
});

describe('languages', () => {
  it('names the language of every Discord locale', () => {
    expect(languageForLocale(Locale.Italian)).toBe('Italian');
    expect(languageForLocale(Locale.PortugueseBR)).toBe('Brazilian Portuguese');
    expect(languageForLocale(Locale.EnglishGB)).toBe('English');
    expect(languageForLocale('xx')).toBe('English');
    for (const name of [...Object.values(LOCALE_LANGUAGES), ...COMMAND_LANGUAGES]) {
      expect(name).toMatch(LANGUAGE_NAME);
    }
  });

  it('offers at most 25 languages to /translate, each once', () => {
    expect(COMMAND_LANGUAGES.length).toBeLessThanOrEqual(25);
    expect(new Set(COMMAND_LANGUAGES).size).toBe(COMMAND_LANGUAGES.length);
  });
});
