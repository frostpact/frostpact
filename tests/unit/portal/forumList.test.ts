import { describe, expect, it } from 'vitest';
import { sumCounts } from '../../../src/modules/portal/chat/forumList.ts';

describe('the counts of a forum in the Chat', () => {
  it('adds the unread messages and the mentions of its posts, and keeps the newest message', () => {
    expect(
      sumCounts([
        { unread: 2, mentions: 1, lastId: 10 },
        undefined,
        { unread: 3, mentions: 0, lastId: 42 },
        { unread: 0, mentions: 0, lastId: null },
      ]),
    ).toEqual({ unread: 5, mentions: 1, lastId: 42 });
  });

  it('is nothing for a forum whose posts have no messages', () => {
    expect(sumCounts([])).toEqual({ unread: 0, mentions: 0, lastId: null });
    expect(sumCounts([undefined])).toEqual({ unread: 0, mentions: 0, lastId: null });
  });
});
