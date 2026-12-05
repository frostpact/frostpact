import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PortalForumPost } from '@api/portal';
import {
  channelPath,
  forumItems,
  forumPath,
  forumPostsPath,
  postPath,
  readForumChoice,
  saveForumChoice,
  shownSort,
  shownView,
  toggleTag,
} from '@portal/lib/forums';
import { ChannelName } from '@portal/pages/chat/ChatListPage';

const post = (id: string): PortalForumPost => ({
  id,
  title: `Post ${id}`,
  author: { id: null, name: 'Vik' },
  createdAt: '2026-12-01T10:00:00.000Z',
  lastActivityAt: '2026-12-01T10:00:00.000Z',
  pinned: false,
  archived: false,
  locked: false,
  tags: [],
  unread: 0,
  mentions: 0,
  excerpt: '',
  image: null,
  followed: false,
  muted: false,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the helpers of the forums', () => {
  it('builds the paths of the pages and of the list of the posts', () => {
    expect(forumPath('9')).toBe('/chat/forum/9');
    expect(postPath('9', '31')).toBe('/chat/forum/9/31');
    expect(channelPath({ id: '9', kind: 'forum' })).toBe('/chat/forum/9');
    expect(channelPath({ id: '5', kind: 'linked' })).toBe('/chat/5');
    expect(forumPostsPath('9', { sort: 'activity', tags: [], q: '' }, null)).toBe(
      '/api/portal/forums/9/posts?sort=activity',
    );
    expect(forumPostsPath('9', { sort: 'created', tags: ['1', '2'], q: 'bear trap' }, '17.31')).toBe(
      '/api/portal/forums/9/posts?sort=created&tags=1%2C2&q=bear+trap&cursor=17.31',
    );
  });

  it('always sends the sort with the cursor, as the cursor does not carry it', () => {
    const path = forumPostsPath('9', { sort: 'activity', tags: [], q: '' }, '17.31');
    expect(path).toBe('/api/portal/forums/9/posts?sort=activity&cursor=17.31');
  });

  it('shows the order and the view chosen, else those of the forum; a media channel always as a gallery', () => {
    const forum = { type: 'forum' as const, defaultSort: 'created' as const, defaultView: 'list' as const };
    expect(shownSort(forum, { sort: null, view: null })).toBe('created');
    expect(shownSort(forum, { sort: 'activity', view: null })).toBe('activity');
    expect(shownView(forum, { sort: null, view: null })).toBe('list');
    expect(shownView(forum, { sort: null, view: 'gallery' })).toBe('gallery');
    expect(shownView({ ...forum, type: 'media' }, { sort: null, view: 'list' })).toBe('gallery');
  });

  it('adds and takes away a tag of the filter', () => {
    expect(toggleTag([], '1')).toEqual(['1']);
    expect(toggleTag(['1', '2'], '1')).toEqual(['2']);
  });

  it('puts the pinned post of the first page on top of the posts of every page', () => {
    const data = {
      pages: [
        { pinned: post('p'), posts: [post('1')], nextCursor: 'x' },
        { pinned: null, posts: [post('2')], nextCursor: null },
      ],
      pageParams: [null, 'x'],
    };
    expect(forumItems(data).map((p) => p.id)).toEqual(['p', '1', '2']);
    expect(forumItems(undefined)).toEqual([]);
  });

  it('lists a post once when it shows on two pages, keeping its first place', () => {
    const data = {
      pages: [
        { pinned: null, posts: [post('1'), post('2')], nextCursor: 'x' },
        { pinned: null, posts: [post('2'), post('3')], nextCursor: null },
      ],
      pageParams: [null, 'x'],
    };
    expect(forumItems(data).map((p) => p.id)).toEqual(['1', '2', '3']);
  });

  it('does not repeat the pinned post when a page shows it too', () => {
    const data = {
      pages: [{ pinned: post('p'), posts: [post('1'), post('p'), post('2')], nextCursor: null }],
      pageParams: [null],
    };
    expect(forumItems(data).map((p) => p.id)).toEqual(['p', '1', '2']);
  });

  it('remembers the order and the view of a forum in the browser, and forgets what it cannot read', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
    expect(readForumChoice('9')).toEqual({ sort: null, view: null });
    saveForumChoice('9', { sort: 'created', view: 'gallery' });
    expect(readForumChoice('9')).toEqual({ sort: 'created', view: 'gallery' });
    store.set('portal-forum:9', '{"sort":"newest","view":3}');
    expect(readForumChoice('9')).toEqual({ sort: null, view: null });
    store.set('portal-forum:9', 'not json');
    expect(readForumChoice('9')).toEqual({ sort: null, view: null });
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(readForumChoice('9')).toEqual({ sort: null, view: null });
    expect(() => saveForumChoice('9', { sort: 'activity', view: null })).not.toThrow();
  });
});

describe('the row of a forum in the Chat', () => {
  const html = (forumType: 'forum' | 'media' | null, unread = 0) =>
    renderToStaticMarkup(
      createElement(ChannelName, { channel: { name: 'guides', forumType, unread, muted: false } }),
    );

  it('shows a forum and a media channel by an icon a screen reader names, a channel by #', () => {
    expect(html('forum')).toContain('aria-label="Forum"');
    expect(html('forum')).toContain('role="img"');
    expect(html('media')).toContain('aria-label="Media channel"');
    expect(html(null)).toContain('# guides');
    expect(html(null)).not.toContain('role="img"');
  });

  it('writes the name in bold while it has unread messages', () => {
    expect(html('forum', 2)).toContain('font-semibold');
    expect(html('forum', 0)).not.toContain('font-semibold');
  });
});
