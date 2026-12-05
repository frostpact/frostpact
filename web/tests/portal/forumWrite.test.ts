import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PortalForum } from '@api/portal';
import { POST_ACTION_LABEL, newPostPath, postActions, reportRefusal, tagIdsOf } from '@portal/lib/forums';
import {
  choosableTags,
  clearPostDraft,
  messageCount,
  postReady,
  postTextLimit,
  readPostDraft,
  savePostDraft,
  validTags,
} from '@portal/lib/postDraft';

const forum = (over: Partial<PortalForum> = {}): PortalForum => ({
  id: '10',
  name: 'town',
  type: 'forum',
  guidelines: null,
  tags: [
    { id: '31', name: 'Events', emoji: null, moderated: false },
    { id: '33', name: 'Staff', emoji: null, moderated: true },
  ],
  requireTag: false,
  slowmode: { post: 0, reply: 0 },
  defaultSort: 'activity',
  defaultView: 'list',
  muted: false,
  followed: false,
  can: { read: true, write: true, createPost: true, attach: true, moderate: false },
  ...over,
});

afterEach(() => vi.unstubAllGlobals());

describe('the draft of a new post', () => {
  it('is kept in the browser for each forum, and goes when cleared', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    expect(readPostDraft('10')).toEqual({ title: '', tags: [], text: '' });
    savePostDraft('10', { title: 'Bear Trap', tags: ['31'], text: 'Rally' });
    expect(store.has('portal-new-post:10')).toBe(true);
    expect(readPostDraft('10')).toEqual({ title: 'Bear Trap', tags: ['31'], text: 'Rally' });
    expect(readPostDraft('11')).toEqual({ title: '', tags: [], text: '' });
    clearPostDraft('10');
    expect(readPostDraft('10')).toEqual({ title: '', tags: [], text: '' });
  });

  it('lives with the page only when the storage is blocked or holds something else', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    });
    expect(() => savePostDraft('10', { title: 'x', tags: [], text: '' })).not.toThrow();
    expect(readPostDraft('10')).toEqual({ title: '', tags: [], text: '' });
    vi.stubGlobal('localStorage', { getItem: () => '{"title":3}', setItem: () => {}, removeItem: () => {} });
    expect(readPostDraft('10')).toEqual({ title: '', tags: [], text: '' });
  });
});

describe('what a new post may have', () => {
  it('offers the moderated tags only to who moderates', () => {
    expect(choosableTags(forum()).map((t) => t.name)).toEqual(['Events']);
    expect(choosableTags(forum({ can: { ...forum().can, moderate: true } })).map((t) => t.name)).toEqual([
      'Events',
      'Staff',
    ]);
  });

  it('keeps of a draft only the tags the person may still choose', () => {
    // 99 is gone from the forum; 33 is moderated and the person does not moderate.
    expect(validTags(forum(), ['31', '99', '33'])).toEqual(['31']);
    expect(validTags(forum({ can: { ...forum().can, moderate: true } }), ['33', '31'])).toEqual(['33', '31']);
  });

  it('takes 10,000 characters where the person writes in posts, else one message', () => {
    expect(postTextLimit(forum())).toBe(10_000);
    expect(postTextLimit(forum({ can: { ...forum().can, write: false } }))).toBe(2000);
  });

  it('counts the messages of Discord a text becomes', () => {
    expect(messageCount('')).toBe(0);
    expect(messageCount('Rally')).toBe(1);
    expect(messageCount(['a '.repeat(450), 'b '.repeat(450), 'c '.repeat(450)].join('\n\n'))).toBe(2);
  });

  it('is ready with a title, a text or an image, the tag the forum asks for, and no upload on its way', () => {
    const draft = { title: 'Bear Trap', tags: [], text: 'Rally' };
    const done = { ready: 0, uploading: false };
    expect(postReady(draft, forum(), done)).toBe(true);
    expect(postReady({ ...draft, title: '  ' }, forum(), done)).toBe(false);
    expect(postReady({ ...draft, text: '' }, forum(), done)).toBe(false);
    expect(postReady({ ...draft, text: '' }, forum(), { ready: 1, uploading: false })).toBe(true);
    expect(postReady(draft, forum(), { ready: 0, uploading: true })).toBe(false);
    expect(postReady(draft, forum({ requireTag: true }), done)).toBe(false);
    expect(postReady({ ...draft, tags: ['31'] }, forum({ requireTag: true }), done)).toBe(true);
    expect(postReady({ ...draft, tags: ['33'] }, forum({ requireTag: true }), done)).toBe(false);
    expect(postReady({ ...draft, title: 'x'.repeat(101) }, forum(), done)).toBe(false);
    expect(
      postReady({ ...draft, text: 'x'.repeat(2001) }, forum({ can: { ...forum().can, write: false } }), done),
    ).toBe(false);
  });

  it('has its page under the forum', () => {
    expect(newPostPath('10')).toBe('/chat/forum/10/new');
  });
});

describe('the menu of a post', () => {
  const post = { followed: false, muted: false, archived: false, pinned: false, locked: false };

  it('offers to follow and mute to everyone, edit and close to its author, the rest to a moderator', () => {
    expect(postActions(post, { edit: false, moderate: false })).toEqual(['follow', 'mute']);
    expect(postActions(post, { edit: true, moderate: false })).toEqual(['follow', 'mute', 'edit', 'close']);
    expect(postActions(post, { edit: true, moderate: true })).toEqual([
      'follow',
      'mute',
      'edit',
      'close',
      'pin',
      'lock',
      'delete',
    ]);
  });

  it('turns each one around when it is on', () => {
    const on = { followed: true, muted: true, archived: true, pinned: true, locked: true };
    expect(postActions(on, { edit: true, moderate: true })).toEqual([
      'unfollow',
      'unmute',
      'edit',
      'reopen',
      'unpin',
      'unlock',
      'delete',
    ]);
    expect(POST_ACTION_LABEL.reopen).toBe('forums.reopenPost');
  });

  it('finds the ids of the tags of a post by their names', () => {
    expect(tagIdsOf(forum(), { tags: ['Staff', 'Events'] })).toEqual(['31', '33']);
    expect(tagIdsOf(forum(), { tags: ['Gone'] })).toEqual([]);
  });
});

describe('the refusal of a write', () => {
  it('reaches the handler, even when the promise settles later', async () => {
    const seen: unknown[] = [];
    const err = new Error('no');
    reportRefusal(Promise.reject(err), (e) => seen.push(e));
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toEqual([err]);
  });

  it('stays quiet when the write goes through', async () => {
    const seen: unknown[] = [];
    reportRefusal(Promise.resolve(1), (e) => seen.push(e));
    await Promise.resolve();
    expect(seen).toEqual([]);
  });
});
