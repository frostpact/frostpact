import type { EmbedBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  EMBED_TEXT_MAX,
  outcomeText,
  privateReply,
  publicReply,
  shownText,
} from '../../../src/modules/translate/render.ts';
import { translateStrings as s } from '../../../src/modules/translate/strings.ts';
import type { TranslateOutcome } from '../../../src/modules/translate/types.ts';

const translated = {
  kind: 'translated',
  text: '**Rally** alle 20:00 <@123> https://x.com/a_b <:wos_bear:99>',
  sourceLanguage: 'Spanish',
  cached: false,
} as const;

const json = (embed: EmbedBuilder | undefined) => embed?.toJSON();

describe('shownText', () => {
  it('keeps formatting, mentions, emoji and URLs as written', () => {
    expect(shownText(translated.text)).toBe(translated.text);
  });

  it('does not let a masked link hide where it goes, not even behind a backslash', () => {
    expect(shownText('see [the castle](https://evil.example)')).toBe(
      'see \\[the castle](https://evil.example)',
    );
    expect(shownText('\\[x](https://evil.example)')).toBe('\\\\\\[x](https://evil.example)');
  });

  it('escapes every masked link of a line, after an alliance tag too', () => {
    expect(shownText('[ELM] rally at [Sunfire Castle](https://evil.example)')).toBe(
      '\\[ELM] rally at \\[Sunfire Castle](https://evil.example)',
    );
    expect(shownText('[a](https://ok.example) and [b](https://evil.example)')).toBe(
      '\\[a](https://ok.example) and \\[b](https://evil.example)',
    );
    expect(shownText('Rally now!\n[Sunfire Castle](https://evil.example) at 20:00')).toBe(
      'Rally now!\n\\[Sunfire Castle](https://evil.example) at 20:00',
    );
    expect(shownText('[`x`](https://evil.example)')).toBe('\\[`x`](https://evil.example)');
  });

  it('leaves every [ behind an odd number of backslashes, inside backticks too', () => {
    // An even number would be escaped backslashes followed by a live [. Code spans are not special: the escape
    // does not depend on where Discord sees code start or end.
    const texts = [
      '[ELM] [x](https://evil.example)',
      '\\\\[x](https://evil.example)',
      '`code` [x](https://evil.example) `\\[y](https://evil.example)`',
      'https://x.example/`a \\[x](https://evil.example) `',
      '```\n\\[x](https://evil.example)\n```',
    ];
    for (const text of texts) {
      for (const [, slashes] of shownText(text).matchAll(/(\\*)\[/g)) {
        expect((slashes ?? '').length % 2).toBe(1);
      }
    }
  });

  it('keeps ordinary text with brackets readable', () => {
    // Discord's markdown shows a backslash before a punctuation character as that character alone.
    const shown = (text: string) => shownText(text).replace(/\\([^0-9A-Za-z\s])/g, '$1');
    for (const text of [
      '[ELM] R4 meeting [today] at 20:00 (server time)',
      'Rally [Bear Trap] in 5 min, coords [X:512 Y:640]',
      'Path C:\\Games\\WOS [backup]',
    ]) {
      expect(shown(text)).toBe(text);
    }
  });

  it('cuts a text longer than an embed allows', () => {
    const shown = shownText('a'.repeat(5000));
    expect(shown).toHaveLength(EMBED_TEXT_MAX);
    expect(shown.endsWith('…')).toBe(true);
  });
});

describe('replies', () => {
  it('answers privately with the translation and the two languages', () => {
    const reply = privateReply(translated, 'Italian', 30);
    expect(reply.content).toBeUndefined();
    expect(json(reply.embeds?.[0])).toMatchObject({
      description: translated.text,
      footer: { text: 'Spanish → Italian' },
    });
  });

  it('replies publicly in an embed that pings nobody and says when it goes away', () => {
    const reply = publicReply(translated, 'Italian', 10);
    expect(reply.allowedMentions).toEqual({ parse: [], repliedUser: false });
    expect(reply.content).toBeUndefined();
    expect(json(reply.embeds?.[0])).toMatchObject({
      description: translated.text,
      footer: { text: 'Spanish → Italian · deleted in 10 min' },
    });
  });

  it('keeps the language the model named to one short line', () => {
    const long = { ...translated, sourceLanguage: `Spanish\n${'x'.repeat(80)}` };
    const footer = json(privateReply(long, 'Italian', 30).embeds?.[0])?.footer?.text ?? '';
    expect(footer.startsWith('Spanish x')).toBe(true);
    expect(footer.length).toBeLessThan(60);
  });

  it('tells why there is no translation', () => {
    const cases: [TranslateOutcome, string][] = [
      [{ kind: 'nothing' }, 'Nothing to translate.'],
      [{ kind: 'already', cached: false }, 'Already in Italian.'],
      [{ kind: 'refused' }, "Couldn't translate this message."],
      [{ kind: 'failed' }, "Couldn't translate this message."],
      [{ kind: 'too_long' }, s.tooLong],
      [{ kind: 'limited' }, 'You can translate up to 30 messages an hour. Try again later.'],
      [{ kind: 'budget' }, s.budget],
      [{ kind: 'unavailable' }, 'Translation service unavailable, try again later.'],
    ];
    for (const [outcome, text] of cases) {
      expect(outcomeText(outcome, 'Italian', 30)).toBe(text);
      expect(privateReply(outcome, 'Italian', 30)).toEqual({ content: text });
    }
    expect(s.budget.startsWith('Monthly translation budget reached')).toBe(true);
  });
});
