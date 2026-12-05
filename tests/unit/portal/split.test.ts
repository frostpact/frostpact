import { describe, expect, it } from 'vitest';
import { splitText } from '../../../src/modules/portal/chat/split.ts';

const words = (n: number, w = 'word') => Array.from({ length: n }, () => w).join(' ');

describe('splitText', () => {
  it('keeps a short text whole, trimmed, and gives nothing for an empty one', () => {
    expect(splitText('  Rally at 20:00  ', 2000)).toEqual(['Rally at 20:00']);
    expect(splitText(' \n\n ', 2000)).toEqual([]);
  });

  it('joins the paragraphs while they fit, and cuts at an empty line', () => {
    expect(splitText('aaaa aaaa\n\nbbbb bbbb\n\ncccc', 20)).toEqual(['aaaa aaaa\n\nbbbb bbbb', 'cccc']);
  });

  it('cuts a long paragraph at its lines, then at its sentences, then at its words', () => {
    expect(splitText('line one is here\nline two is here', 20)).toEqual([
      'line one is here',
      'line two is here',
    ]);
    expect(splitText('First one. Second one! Third one?', 20)).toEqual([
      'First one.',
      'Second one!',
      'Third one?',
    ]);
    expect(splitText(words(6), 12)).toEqual(['word word', 'word word', 'word word']);
  });

  it('cuts a word longer than a message anywhere, never inside a character', () => {
    expect(splitText('x'.repeat(25), 10)).toEqual(['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)]);
    expect(splitText('😀'.repeat(5), 4)).toEqual(['😀😀', '😀😀', '😀']);
  });

  it('keeps the indentation of a paragraph after the first', () => {
    expect(splitText('intro\n\n    code', 2000)).toEqual(['intro\n\n    code']);
    expect(splitText('intro text\n\n    code', 12)).toEqual(['intro text', '    code']);
  });

  it('gives messages within the limit that hold every word of the text, in order', () => {
    const text = [
      words(300, 'alpha'),
      words(50, 'beta.') + '\n' + words(400, 'gamma'),
      'z'.repeat(2500),
    ].join('\n\n');
    const parts = splitText(text, 2000);
    expect(parts.every((p) => p.length <= 2000 && p.trim() !== '')).toBe(true);
    expect(parts.join(' ').split(/\s+/).join('')).toBe(text.split(/\s+/).join(''));
  });
});
