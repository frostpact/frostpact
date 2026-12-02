import { describe, expect, it } from 'vitest';
import { mentionedByName, mentionsByName } from '../../../src/modules/bridge/stored.ts';

describe('mentionsByName', () => {
  const yes: [string, string][] = [
    ['hello @sasha', 'Sasha'],
    ['@SASHA!', 'Sasha'],
    ['@Саша привет', 'саша'],
    ['@ОЛЕГ, привет', 'Олег'],
    ['@ilker selam', 'İlker'],
    ['@İLKER selam', 'ilker'],
    ['@IRMAK selam', 'ırmak'],
    ['@小明 你好', '小明'],
    ['@小明，你好', '小明'],
    ['@小明。', '小明'],
    ['你好 @小明', '小明'],
    ['你好@小明', '小明'], // a Chinese letter before the @ does not glue it to a word
    ['こんにちは@小明', '小明'],
    ['(@Sasha)', 'Sasha'],
    ['**@Sasha**', 'Sasha'],
    ['_@Sasha_', 'Sasha'], // the italic of Discord
    ['__@Sasha__', 'Sasha'], // the underline of Discord
    ['*_@Sasha_*', 'Sasha'],
    ['ok _@Sasha_ ok', 'Sasha'],
    ['@Sasha_', 'Sasha'],
    ["@Sasha's map", 'Sasha'],
    ['@Sasha-san', 'Sasha'],
    ['@Sasha"', 'Sasha'],
    ['> @Sasha', 'Sasha'],
    ['`@Sasha`', 'Sasha'],
    ['@Big Boss come', 'Big'],
    ['@Al is here', 'Al'],
    ['@[ELM]Sasha ok', '[ELM]Sasha'],
    ['@Sasha ok', 'Sasha'],
    ['@émile', 'émile'],
    ['@e\u0301mile', 'émile'], // decomposed in the text
    ['@émile', 'e\u0301mile'], // decomposed in the nickname
    ['@Sasha ok', ' Sasha '],
    ['@Sasha', 'Sasha'],
  ];
  const no: [string, string][] = [
    ['@小明你好', '小明'], // ambiguous without a space: not recognised (documented limit)
    ['email a@b.com', 'b.com'],
    ['@ hi', ''],
    ['@ hi', '   '],
    ['@Sashaok', 'Sasha'],
    ['Sasha', 'Sasha'],
    ['@Sasha_1', 'Sasha'],
    ['@Sasha__x', 'Sasha'],
    ['@Sasha2', 'Sasha'],
    ['x_@Sasha', 'Sasha'], // a _ inside a word is not the italic
    ['x__@Sasha', 'Sasha'],
    ['1_@Sasha', 'Sasha'],
    ['foo_@bar', 'bar'],
    ['user1@Sasha', 'Sasha'],
    ['Привет@Саша', 'Саша'],
    ['α@Sasha', 'Sasha'],
  ];
  it.each(yes)('finds %j for %j', (content, nick) => expect(mentionsByName(content, nick)).toBe(true));
  it.each(no)('does not find %j for %j', (content, nick) =>
    expect(mentionsByName(content, nick)).toBe(false),
  );
  it('protects the special characters of a regular expression in the nickname', () => {
    expect(mentionsByName('@a.c', 'a.c')).toBe(true);
    expect(mentionsByName('@abc', 'a.c')).toBe(false);
    expect(mentionsByName('@(x)+', '(x)+')).toBe(true);
  });
});

describe('mentionedByName', () => {
  const people = [{ nickname: 'Big' }, { nickname: 'Big Boss' }, { nickname: 'Al' }];
  it('chooses the longest nickname at the same place', () => {
    expect(mentionedByName('look @Big Boss', people).map((p) => p.nickname)).toEqual(['Big Boss']);
    expect(mentionedByName('look @Big Boss and @Big', people).map((p) => p.nickname)).toEqual([
      'Big',
      'Big Boss',
    ]);
    expect(mentionedByName('look @Big', people).map((p) => p.nickname)).toEqual(['Big']);
  });
});
