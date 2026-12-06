import { describe, expect, it } from 'vitest';
import { diffWords, messageChanges } from '@portal/lib/diff';

describe('diffWords', () => {
  it('marks the words that changed and keeps the rest, spaces and new lines included', () => {
    expect(diffWords('Trap 1 at 12:00 UTC.\nJoin.', 'Trap 1 at 13:30 UTC.\nJoin.')).toEqual([
      { kind: 'same', text: 'Trap 1 at ' },
      { kind: 'removed', text: '12:00' },
      { kind: 'added', text: '13:30' },
      { kind: 'same', text: ' UTC.\nJoin.' },
    ]);
  });

  it('gives one part for equal texts, and the whole text when nothing is shared', () => {
    expect(diffWords('a b', 'a b')).toEqual([{ kind: 'same', text: 'a b' }]);
    expect(diffWords('', 'new')).toEqual([{ kind: 'added', text: 'new' }]);
  });
});

describe('messageChanges', () => {
  it('compares the messages by position: same, changed, new and removed', () => {
    const changes = messageChanges(['# A', 'B 10 waves', 'C'], ['# A ', 'B 20 waves']);
    expect(changes.map((c) => c.kind)).toEqual(['same', 'changed', 'removed']);
    expect(messageChanges(['A'], ['A', 'B']).map((c) => c.kind)).toEqual(['same', 'added']);
  });
});
