const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * NFC, then no capitals, with the Turkish `İ` and `ı` folded on `i` (so `@ilker` finds `İlker` and `@IRMAK` finds
 * `ırmak`). Every step keeps one character for one character, so the positions stay the same.
 */
const fold = (s: string) => s.normalize('NFC').replace(/[İı]/gu, 'i').toLowerCase();

/** A letter, a mark or a digit: part of a word. */
const WORD = '\\p{L}\\p{M}\\p{N}';
/** The scripts written without spaces between the words that the alliance uses: Chinese and Japanese. */
const NO_SPACES = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}';
/**
 * Before the `@`: the start, a character that is not part of a word, a Chinese or Japanese letter (`你好@小明`), or the
 * `_` of the italic and the underline of Discord when it opens the word (`_@Sasha_`, `__@Sasha__`). A letter of another
 * script, a digit or a `_` inside a word do not: `a@b.com`, `user1@Sasha` and `x_@Sasha` are no mentions.
 */
const BEFORE = `(?<=^|[^${WORD}_]|[${NO_SPACES}]|(?:^|[^${WORD}_])_+)`;
/** After the nickname: a character that is not part of a word, or the `_` that closes the italic (not `@Sasha_1`). */
const AFTER = `(?![${WORD}]|_+[${WORD}])`;

/** The positions where `@nickname` is written in the text; empty for an empty nickname. */
export function mentionPositions(content: string, nickname: string): number[] {
  const nick = fold(nickname.trim());
  if (nick === '') return [];
  const re = new RegExp(`${BEFORE}@${escape(nick)}${AFTER}`, 'gu');
  return [...fold(content).matchAll(re)].map((m) => m.index);
}

/**
 * `@Sasha` written by hand on Discord for a person of the portal. Limits: `@小明你好` is not recognised (without
 * spaces a name followed by letters is ambiguous); a Thai letter before the `@` blocks it as a Latin one does; and with
 * two nicknames where one starts as the other (`Big` and `Big Boss`) this function alone cannot choose:
 * `mentionedByName` does.
 */
export function mentionsByName(content: string, nickname: string): boolean {
  return mentionPositions(content, nickname).length > 0;
}

/** The people a text mentions by name; at the same place the longest nickname wins (`@Big Boss` is not `Big`). */
export function mentionedByName<T extends { nickname: string }>(content: string, people: readonly T[]): T[] {
  const found = people.map((p) => ({
    p,
    at: mentionPositions(content, p.nickname),
    len: fold(p.nickname.trim()).length,
  }));
  const longest = new Map<number, number>();
  for (const f of found) for (const at of f.at) longest.set(at, Math.max(longest.get(at) ?? 0, f.len));
  return found.filter((f) => f.at.some((at) => longest.get(at) === f.len)).map((f) => f.p);
}
