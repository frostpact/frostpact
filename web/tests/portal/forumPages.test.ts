import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { PortalForumPost } from '@api/portal';
import { TagFilter } from '@portal/pages/forums/ForumFilters';
import { PostHeader } from '@portal/pages/forums/PostHeader';
import { ForumEmpty, PostList } from '@portal/pages/forums/PostList';

const NOW = new Date('2026-12-01T12:00:00Z');
const post = (over: Partial<PortalForumPost> = {}): PortalForumPost => ({
  id: '31',
  title: 'Bear Trap',
  author: { id: null, name: 'Vik' },
  createdAt: '2026-12-01T10:00:00.000Z',
  lastActivityAt: '2026-12-01T11:00:00.000Z',
  pinned: false,
  archived: false,
  locked: false,
  tags: ['Events'],
  unread: 0,
  mentions: 0,
  excerpt: 'Rally at the trap',
  image: null,
  followed: false,
  muted: false,
  ...over,
});
const inRouter = (element: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, element));
const list = (posts: PortalForumPost[], view: 'list' | 'gallery') =>
  inRouter(createElement(PostList, { forumId: '9', posts, view, now: NOW }));

describe('the list of the posts of a forum', () => {
  it('links each post to its page, in a list named Posts, with its excerpt, author, activity and tags', () => {
    const html = list([post(), post({ id: '32', title: 'Hero Skill List' })], 'list');
    expect(html).toContain('aria-label="Posts"');
    expect(html).toContain('href="/chat/forum/9/31"');
    expect(html).toContain('href="/chat/forum/9/32"');
    expect(html).toContain('Rally at the trap');
    expect(html).toContain('by <bdi>Vik</bdi>');
    expect(html).toContain('Active 1 hour ago');
    expect(html).toContain('>Events<');
  });

  it('writes the title in bold while it has unread messages, and names the count, the mention and the marks', () => {
    const html = list([post({ unread: 3, mentions: 1, pinned: true, locked: true, archived: true })], 'list');
    expect(html).toContain('font-semibold');
    expect(html).toContain('3 new messages');
    expect(html).toContain('aria-label="You were mentioned"');
    for (const name of ['Pinned', 'Locked', 'Closed']) expect(html).toContain(`aria-label="${name}"`);
    expect(list([post()], 'list')).not.toContain('font-semibold');
  });

  it('names a person who left as a former member', () => {
    expect(list([post({ author: { id: null, name: null } })], 'list')).toContain('Former member');
  });

  it('shows a gallery of cards, the picture of a post as decoration and a placeholder without a picture of the portal', () => {
    const html = list(
      [
        post({ image: '/media/a/7/1' }),
        post({ id: '32', image: null }),
        post({ id: '33', image: 'https://evil.example.org/x.png' }),
      ],
      'gallery',
    );
    expect(html).toContain('aria-label="Posts"');
    expect(html).toContain('<img src="/media/a/7/1" alt=""');
    expect(html).not.toContain('evil.example.org');
    expect(html.match(/<img /g)).toHaveLength(1);
  });
});

describe('the empty list of a forum', () => {
  it('says there are no posts, or that none passes the filters, as a status', () => {
    expect(renderToStaticMarkup(createElement(ForumEmpty, { filtered: false }))).toMatch(
      /role="status"[^>]*>No posts yet\.</,
    );
    expect(renderToStaticMarkup(createElement(ForumEmpty, { filtered: true }))).toContain('No posts match.');
  });
});

describe('the tags of a forum', () => {
  it('are buttons that say whether they filter, All pressed when none does', () => {
    const tags = [
      { id: '1', name: 'Events', emoji: '🐻', moderated: false },
      { id: '2', name: 'Heroes', emoji: null, moderated: false },
    ];
    const chosen = renderToStaticMarkup(
      createElement(TagFilter, { tags, chosen: ['2'], onChange: () => {} }),
    );
    expect(chosen).toContain('role="group" aria-label="Tags"');
    expect(chosen).toMatch(/aria-pressed="false"[^>]*>All</);
    expect(chosen).toMatch(/aria-pressed="true"[^>]*>.*Heroes/);
    const none = renderToStaticMarkup(createElement(TagFilter, { tags, chosen: [], onChange: () => {} }));
    // A pressed button starts with its check.
    expect(none).toMatch(/aria-pressed="true"[^>]*>.*?All</);
    expect(none.match(/aria-pressed="true"/g)).toHaveLength(1);
  });
});

describe('the header of a post', () => {
  const header = (over: { historyFailed?: boolean } = {}) =>
    renderToStaticMarkup(
      createElement(PostHeader, {
        post: { pinned: false, locked: true, archived: false, tags: ['Events'] },
        forumName: 'guides',
        historyFailed: false,
        retrying: false,
        onRetry: () => {},
        ...over,
      }),
    );

  it('names the forum, the marks and the tags of the post', () => {
    const html = header();
    expect(html).toContain('# <bdi>guides</bdi>');
    expect(html).toContain('aria-label="Locked"');
    expect(html).toContain('>Events<');
    expect(html).not.toContain('role="status"');
  });

  it('says that the older messages did not load, with a Retry, as a status', () => {
    const html = header({ historyFailed: true });
    expect(html).toMatch(/role="status"/);
    expect(html).toContain('Couldn&#x27;t load older messages.');
    expect(html).toContain('>Retry<');
  });
});
