import { describe, expect, it } from 'vitest';
import { cutText, messageLink, plain } from '../../../src/core/text.ts';
import { optionalTextValue } from '../../../src/core/interactions/modalFields.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import type { ModalSubmitInteraction } from 'discord.js';

const BS = '\\';

/** A `[` starts a masked link only when an even number of backslashes (zero included) stands before it. */
function everyBracketEscaped(shown: string): boolean {
  for (let i = 0; i < shown.length; i++) {
    if (shown[i] !== '[') continue;
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && shown[j] === BS; j--) backslashes++;
    if (backslashes % 2 === 0) return false;
  }
  return true;
}

/** What Discord shows: a backslash before a character that is not a letter, a digit or a space shows that character. */
function shownAs(shown: string): string {
  return shown.replaceAll(/\\([^0-9A-Za-z\s])/g, '$1');
}

describe('text helpers', () => {
  it('escapes markdown and masked links in user text', () => {
    expect(plain('**bold** [x](https://e.vil)')).toBe('\\*\\*bold\\*\\* \\[x](https://e.vil)');
  });

  // Each [ gets a backslash, so no masked link survives; what Discord shows is still the text as typed.
  it.each([
    {
      name: 'an alliance tag before a link',
      typed: '[ELM] official SvS rewards: [claim here](https://evil.example/claim)',
      escaped: '\\[ELM] official SvS rewards: \\[claim here](https://evil.example/claim)',
    },
    {
      name: 'two links on one line',
      typed: '[a](https://ok.example) and [b](https://evil.example)',
      escaped: '\\[a](https://ok.example) and \\[b](https://evil.example)',
    },
    {
      name: 'a link at the start of a later line',
      typed: 'rally at 21:00\n[map](https://evil.example)',
      escaped: 'rally at 21:00\n\\[map](https://evil.example)',
    },
    // The backticks are escaped too, so no code span or block keeps its content out of the escape.
    {
      name: 'backticks inside the link text',
      typed: 'see [`x`](https://evil.example)',
      escaped: 'see \\[\\`x\\`](https://evil.example)',
    },
    {
      name: 'a link inside backticks',
      typed: '`[d](https://evil.example)`',
      escaped: '\\`\\[d](https://evil.example)\\`',
    },
    {
      name: 'a link inside a code block',
      typed: '```\n[c](https://evil.example)\n```',
      escaped: '\\`\\`\\`\n\\[c](https://evil.example)\n\\`\\`\\`',
    },
    // A typed backslash is doubled, then the [ gets its own: always an odd number before it.
    {
      name: 'a typed backslash before [',
      typed: `${BS}[x](https://evil.example)`,
      escaped: `${BS.repeat(3)}[x](https://evil.example)`,
    },
    {
      name: 'two typed backslashes before [',
      typed: `${BS.repeat(2)}[x](https://evil.example)`,
      escaped: `${BS.repeat(5)}[x](https://evil.example)`,
    },
  ])('leaves no masked link active: $name', ({ typed, escaped }) => {
    const shown = plain(typed);
    expect(shown).toBe(escaped);
    expect(everyBracketEscaped(shown)).toBe(true);
    expect(shownAs(shown)).toBe(typed);
  });

  it('keeps text with brackets readable as typed', () => {
    for (const typed of ['[ELM] Bob [R4]', 'farm [2] of 3 ] [', '**[ELM]** __rally__ ||at|| ~~21~~ \\o/']) {
      const shown = plain(typed);
      expect(everyBracketEscaped(shown), typed).toBe(true);
      expect(shownAs(shown), typed).toBe(typed);
    }
    expect(plain('[ELM] Bob [R4]')).toBe('\\[ELM] Bob \\[R4]');
  });

  // Markdown that only works at the start of a line gets a backslash there; what Discord shows is the text as typed.
  it.each([
    { name: 'a heading', typed: '# Free gems', escaped: '\\# Free gems' },
    { name: 'a smaller heading on a later line', typed: 'hi\n### claim now', escaped: 'hi\n\\### claim now' },
    { name: 'subtext', typed: '-# sent by staff', escaped: '\\-# sent by staff' },
    { name: 'a block quote', typed: '> R5 said so', escaped: '\\> R5 said so' },
    { name: 'a multi-line quote', typed: '>>> rules', escaped: '\\>>> rules' },
    { name: 'a bulleted list', typed: '- one\n- two', escaped: '\\- one\n\\- two' },
    { name: 'a numbered list', typed: '1. one\n2. two', escaped: '1\\. one\n2\\. two' },
    // Tabs before the markdown, or between the sign and the text, count as spaces.
    { name: 'a heading after a tab', typed: '\t# Free gems', escaped: '\t\\# Free gems' },
    { name: 'subtext after a tab', typed: 'hi\n\t-# sent by staff', escaped: 'hi\n\t\\-# sent by staff' },
    { name: 'a block quote after a tab', typed: '\t> R5 said so', escaped: '\t\\> R5 said so' },
    { name: 'a multi-line quote after a tab', typed: '\t>>> rules', escaped: '\t\\>>> rules' },
    { name: 'a bulleted list after a tab', typed: '\t- one\n\t- two', escaped: '\t\\- one\n\t\\- two' },
    { name: 'a numbered list after a tab', typed: '\t1. one', escaped: '\t1\\. one' },
    { name: 'spaces and tabs before a heading', typed: ' \t ## claim', escaped: ' \t \\## claim' },
    {
      name: 'a tab after the sign',
      typed: '#\tFree\n-\tone\n>\tquote\n-#\tsmall',
      escaped: '\\#\tFree\n\\-\tone\n\\>\tquote\n\\-#\tsmall',
    },
  ])('keeps line-start markdown as plain text: $name', ({ typed, escaped }) => {
    const shown = plain(typed);
    expect(shown).toBe(escaped);
    expect(shownAs(shown)).toBe(typed);
  });

  it('leaves the same characters alone inside a line', () => {
    expect(plain('R4 - R5 > all # 1. ok -# no')).toBe('R4 - R5 > all # 1. ok -# no');
  });

  it('builds a link to a message', () => {
    expect(messageLink('g', 'c', 'm')).toBe('https://discord.com/channels/g/c/m');
  });

  it('reads a missing modal text field as empty', () => {
    const { interaction } = fakeInteraction({ kind: 'modal', fields: { name: 'Training' } });
    const modal = interaction as unknown as ModalSubmitInteraction;
    expect(optionalTextValue(modal, 'name')).toBe('Training');
    expect(optionalTextValue(modal, 'duration')).toBe('');
  });
});

describe('cutText', () => {
  it('cuts by characters without splitting an emoji, the "…" counted in the maximum', () => {
    expect(cutText('abc', 3)).toBe('abc');
    expect(cutText('abcd', 3)).toBe('ab…');
    expect(cutText('🔥🔥🔥🔥', 3)).toBe('🔥🔥…');
    expect(cutText('🇮🇹🇮🇹🇮🇹🇮🇹', 3)).toBe('🇮🇹🇮🇹…');
    expect(cutText('👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦', 2)).toBe('👨‍👩‍👧‍👦…');
  });
});
