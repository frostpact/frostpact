/** From the widest cut to the narrowest: paragraphs, lines, sentences, words. */
const LEVELS: readonly { sep: RegExp; joiner: string }[] = [
  { sep: /\n(?:[^\S\n]*\n)+/, joiner: '\n\n' },
  { sep: /\n/, joiner: '\n' },
  { sep: /(?<=[.!?…])\s+/, joiner: ' ' },
  { sep: /\s+/, joiner: ' ' },
];

/** Paragraphs and lines keep their indentation (a code block); sentences and words lose their spaces. */
const clean = (part: string, level: number) => (level <= 1 ? part.replace(/^\n+|\s+$/g, '') : part.trim());

/**
 * A text cut into messages of at most `max` characters (UTF-16 units, as the length of a message is checked): at the
 * paragraphs (an empty line), then at the lines, then at the sentences, then at the words, then anywhere but inside a
 * character. Parts join while they fit, with what separated them; no message is empty.
 */
export function splitText(text: string, max: number): string[] {
  return pack(text.trim(), max, 0);
}

function pack(text: string, max: number, level: number): string[] {
  if (text === '') return [];
  if (text.length <= max) return [text];
  const cut = LEVELS[level];
  if (cut === undefined) return hardCut(text, max);
  const out: string[] = [];
  let current = '';
  for (const raw of text.split(cut.sep)) {
    const part = clean(raw, level);
    if (part === '') continue;
    const joined = current === '' ? part : `${current}${cut.joiner}${part}`;
    if (joined.length <= max) {
      current = joined;
      continue;
    }
    if (current !== '') out.push(current);
    if (part.length <= max) {
      current = part;
      continue;
    }
    // Too long for one message: cut it finer; its last piece may still take the next part.
    const pieces = pack(part, max, level + 1);
    current = pieces.pop() ?? '';
    out.push(...pieces);
  }
  if (current !== '') out.push(current);
  return out;
}

/** Anywhere, but never inside a character (a surrogate pair stays whole). */
function hardCut(text: string, max: number): string[] {
  const out: string[] = [];
  let current = '';
  for (const char of text) {
    if (current.length + char.length > max) {
      out.push(current);
      current = '';
    }
    current += char;
  }
  if (current !== '') out.push(current);
  return out;
}
