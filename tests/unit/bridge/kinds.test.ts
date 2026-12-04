import { describe, expect, it } from 'vitest';
import { isAdminLinked, isForumPost, isForumRow, isThread } from '../../../src/modules/bridge/kinds.ts';

type Kind = 'linked' | 'ticket' | 'suggestion' | 'forum';
const row = (kind: Kind, parentId: string | null) => ({ kind, parentId });
const ALL: Kind[] = ['linked', 'ticket', 'suggestion', 'forum'];

describe('the kinds of the places of the portal', () => {
  it('a thread is any row with a parent: a post of #suggestions or of a linked forum', () => {
    expect(isThread(row('suggestion', '1'))).toBe(true);
    expect(isThread(row('forum', '1'))).toBe(true);
    for (const kind of ALL) expect(isThread(row(kind, null))).toBe(false);
  });

  it('the row of a forum has no parent and is #suggestions or a linked forum', () => {
    expect(isForumRow(row('suggestion', null))).toBe(true);
    expect(isForumRow(row('forum', null))).toBe(true);
    expect(isForumRow(row('linked', null))).toBe(false);
    expect(isForumRow(row('ticket', null))).toBe(false);
    expect(isForumRow(row('suggestion', '1'))).toBe(false);
    expect(isForumRow(row('forum', '1'))).toBe(false);
  });

  it('an Admin links the channels of the chat and the forums, never their posts', () => {
    expect(isAdminLinked(row('linked', null))).toBe(true);
    expect(isAdminLinked(row('forum', null))).toBe(true);
    expect(isAdminLinked(row('forum', '1'))).toBe(false);
    expect(isAdminLinked(row('suggestion', null))).toBe(false);
    expect(isAdminLinked(row('ticket', null))).toBe(false);
  });

  it('a post of a linked forum has the kind forum and a parent', () => {
    expect(isForumPost(row('forum', '1'))).toBe(true);
    expect(isForumPost(row('forum', null))).toBe(false);
    expect(isForumPost(row('suggestion', '1'))).toBe(false);
  });
});
