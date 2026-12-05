import { describe, expect, it } from 'vitest';
import { UserFacingError } from '../../../src/core/errors.ts';
import { ERROR_KEYS } from '../../../src/core/errorKeys.ts';
import { postTags } from '../../../src/modules/portal/chat/postWriter.ts';
import { slowmodeWait } from '../../../src/modules/portal/chat/slowmode.ts';

const TAGS = [
  { id: '31', name: 'Events', moderated: false, emoji: null },
  { id: '32', name: 'Heroes', moderated: false, emoji: null },
  { id: '33', name: 'Staff', moderated: true, emoji: null },
];
const keyOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return err instanceof UserFacingError ? err.detail?.key : String(err);
  }
  return null;
};

describe('the tags of a new post', () => {
  it('gives the webhook the open tags and the bot the moderated ones, once each', () => {
    expect(postTags(['31', '33', '31'], TAGS, false, true)).toEqual({ open: ['31'], moderated: ['33'] });
    expect(postTags([], TAGS, false, false)).toEqual({ open: [], moderated: [] });
  });

  it('refuses a tag the forum does not have, and a moderated one to who does not moderate', () => {
    expect(keyOf(() => postTags(['99'], TAGS, false, true))).toBe(ERROR_KEYS.forumTagUnknown);
    expect(keyOf(() => postTags(['33'], TAGS, false, false))).toBe(ERROR_KEYS.forumTagUnknown);
  });

  it('needs an open tag in a forum that requires one: the webhook makes the post', () => {
    expect(keyOf(() => postTags([], TAGS, true, false))).toBe(ERROR_KEYS.forumTagRequired);
    expect(keyOf(() => postTags(['33'], TAGS, true, true))).toBe(ERROR_KEYS.forumTagRequired);
    expect(postTags(['32'], TAGS, true, false)).toEqual({ open: ['32'], moderated: [] });
  });
});

describe('the wait of a slow mode', () => {
  const now = new Date('2026-12-05T12:00:00Z');
  const ago = (s: number) => new Date(now.getTime() - s * 1000);

  it('counts the seconds left from the last post or message, rounded up', () => {
    expect(slowmodeWait(ago(100), 600, now)).toBe(500);
    expect(slowmodeWait(ago(599.5), 600, now)).toBe(1);
  });

  it('is nothing without a slow mode, without a last one, or once it has passed', () => {
    expect(slowmodeWait(ago(10), 0, now)).toBe(0);
    expect(slowmodeWait(null, 600, now)).toBe(0);
    expect(slowmodeWait(ago(600), 600, now)).toBe(0);
  });
});
