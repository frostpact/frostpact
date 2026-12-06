import { describe, expect, it } from 'vitest';
import type { CreateAnswer, UpdateAnswer } from '../../../src/adapters/writing.ts';
import {
  checkAnswer,
  cutTitle,
  DRAFT_MESSAGE_MAX,
  MAX_ANSWER_LINE,
} from '../../../src/modules/writing/answer.ts';

const tags = [
  { id: '11', name: 'Events' },
  { id: '12', name: 'Heroes' },
];
const created = (over: Partial<CreateAnswer> = {}): CreateAnswer => ({
  kind: 'create',
  title: ' Bear Trap ',
  tagIds: ['12', '99', '12'],
  messages: ['  # Bear Trap\nAt 12:00 UTC.  ', '   ', 'Second'],
  questions: [' When? ', '', 'a', 'b', 'c', 'd', 'e'],
  ...over,
});

describe('checkAnswer', () => {
  it('cleans a new post: title, tags of the forum only, no empty messages, at most 5 questions', () => {
    expect(checkAnswer(created(), { tags, title: null })).toEqual({
      kind: 'create',
      title: 'Bear Trap',
      tagIds: ['12'],
      messages: ['# Bear Trap\nAt 12:00 UTC.', 'Second'],
      questions: ['When?', 'a', 'b', 'c', 'd'],
    });
  });

  it('takes the title of the author when the model gives none, and refuses a post without one', () => {
    expect(checkAnswer(created({ title: '  ' }), { tags, title: 'Foundry' })).toMatchObject({
      title: 'Foundry',
    });
    expect(checkAnswer(created({ title: '' }), { tags, title: null })).toBeNull();
  });

  it('splits a message over 1,900 characters and refuses more than 10 messages or none', () => {
    const long = `${'a'.repeat(1500)}\n\n${'b'.repeat(1000)}`;
    const split = checkAnswer(created({ messages: [long] }), { tags, title: null });
    expect(split?.messages).toEqual(['a'.repeat(1500), 'b'.repeat(1000)]);
    expect(split!.messages.every((m) => m.length <= DRAFT_MESSAGE_MAX)).toBe(true);
    expect(checkAnswer(created({ messages: Array(11).fill('m') }), { tags, title: null })).toBeNull();
    expect(checkAnswer(created({ messages: [' '] }), { tags, title: null })).toBeNull();
  });

  it('keeps an update with at most 10 changes', () => {
    const answer: UpdateAnswer = {
      kind: 'update',
      messages: ['m'],
      changes: Array(12).fill('c'),
      questions: [],
    };
    expect(checkAnswer(answer, { tags: [], title: null })).toEqual({
      kind: 'update',
      messages: ['m'],
      changes: Array(10).fill('c'),
      questions: [],
    });
  });

  const updated = (messages: string[]): UpdateAnswer => ({
    kind: 'update',
    messages,
    changes: [],
    questions: [],
  });

  it('keeps a message of an update up to 2,000 characters whole, as a message of the post may be', () => {
    const long = `${'a'.repeat(1000)} ${'b'.repeat(949)}`;
    expect(long.length).toBe(1950);
    expect(checkAnswer(updated([long, 'Second']), { tags: [], title: null })?.messages).toEqual([
      long,
      'Second',
    ]);
  });

  it('splits a message of an update only above 2,000 characters', () => {
    const long = `${'a'.repeat(1990)}\n\n${'b'.repeat(508)}`;
    expect(long.length).toBe(2500);
    expect(checkAnswer(updated([long]), { tags: [], title: null })?.messages).toEqual([
      'a'.repeat(1990),
      'b'.repeat(508),
    ]);
  });

  it('keeps the empty messages of an update in place, as an image-only message of the post is', () => {
    expect(checkAnswer(updated([' First ', '  ', 'Third']), { tags: [], title: null })?.messages).toEqual([
      'First',
      '',
      'Third',
    ]);
  });

  it('refuses an update with no text in any message, or with more than 10 messages', () => {
    expect(checkAnswer(updated(['', '  ']), { tags: [], title: null })).toBeNull();
    expect(checkAnswer(updated([]), { tags: [], title: null })).toBeNull();
    expect(checkAnswer(updated(['m', ...Array<string>(10).fill('')]), { tags: [], title: null })).toBeNull();
  });
});

describe('checkAnswer: long questions and changes', () => {
  const words = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ');
  const endsOnWord = (s: string) => {
    const body = s.slice(0, -1);
    return words.split(' ').includes(body.slice(body.lastIndexOf(' ') + 1));
  };

  it('cuts a question of 500 characters to at most 300, on a whole word, with an ellipsis', () => {
    const answer = checkAnswer(created({ questions: [words.slice(0, 500)] }), { tags, title: null });
    const [question] = answer?.questions ?? [];
    expect(question!.length).toBeLessThanOrEqual(MAX_ANSWER_LINE);
    expect(question!.endsWith('…')).toBe(true);
    expect(question!.length).toBeGreaterThan(MAX_ANSWER_LINE / 2);
    expect(words.startsWith(question!.slice(0, -1))).toBe(true);
    expect(endsOnWord(question!)).toBe(true);
  });

  it('cuts the changes of an update the same way', () => {
    const answer: UpdateAnswer = {
      kind: 'update',
      messages: ['m'],
      changes: [words, 'Short'],
      questions: [],
    };
    const checked = checkAnswer(answer, { tags: [], title: null });
    if (checked?.kind !== 'update') throw new Error('expected an update');
    expect(checked.changes[0]!.length).toBeLessThanOrEqual(MAX_ANSWER_LINE);
    expect(checked.changes[0]!.endsWith('…')).toBe(true);
    expect(endsOnWord(checked.changes[0]!)).toBe(true);
    expect(checked.changes[1]).toBe('Short');
  });

  it('keeps a question of exactly 300 characters as it is', () => {
    const exact = 'q'.repeat(MAX_ANSWER_LINE);
    expect(checkAnswer(created({ questions: [exact] }), { tags, title: null })?.questions).toEqual([exact]);
  });

  it('cuts a single word of 400 characters to 299 characters and an ellipsis', () => {
    const cut = checkAnswer(created({ questions: ['x'.repeat(400)] }), { tags, title: null })?.questions[0];
    expect(cut).toBe(`${'x'.repeat(MAX_ANSWER_LINE - 1)}…`);
  });
});

describe('cutTitle', () => {
  it('cuts at a word within 100 characters, and never inside a character', () => {
    const words = `${'word '.repeat(30)}end`;
    const cut = cutTitle(words);
    expect(cut.length).toBeLessThanOrEqual(100);
    expect(cut.endsWith('word')).toBe(true);
    expect(cutTitle('🐻'.repeat(60))).toBe('🐻'.repeat(50));
    expect(cutTitle('Short')).toBe('Short');
  });
});
