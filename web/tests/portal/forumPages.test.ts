import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { PortalForumPost } from '@api/portal';
import { PickedImages } from '@portal/pages/chat/useImageUploads';
import { TagChooser, TagFilter } from '@portal/pages/forums/ForumFilters';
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
        post: {
          pinned: false,
          locked: true,
          archived: false,
          followed: false,
          muted: false,
          tags: ['Events'],
        },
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

describe('the tags of a new post', () => {
  const tags = [
    { id: '31', name: 'Events', emoji: '🐻', moderated: false },
    { id: '33', name: 'Staff', emoji: null, moderated: true },
  ];

  it('presses the chosen tags and marks a moderated one with its name', () => {
    const html = inRouter(createElement(TagChooser, { tags, chosen: ['31'], onChange: () => {} }));
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*Events/);
    expect(html).toMatch(/aria-pressed="false"[^>]*>.*Staff/);
    expect(html).toContain('aria-label="Moderators only"');
  });

  it('lets no more tag be pressed once five are', () => {
    const many = Array.from({ length: 6 }, (_, i) => ({
      id: String(i),
      name: `T${i}`,
      emoji: null,
      moderated: false,
    }));
    const html = inRouter(
      createElement(TagChooser, { tags: many, chosen: ['0', '1', '2', '3', '4'], onChange: () => {} }),
    );
    expect(html.match(/disabled=""/g)).toHaveLength(1);
  });
});

describe('the images chosen for a message or a post', () => {
  it('shows each with its name, a spinner while it uploads and its Remove', () => {
    const image = (key: number, uploadId: string | null) => ({
      key,
      name: `map-${key}.png`,
      previewUrl: `blob:${key}`,
      uploadId,
      controller: new AbortController(),
    });
    const html = inRouter(
      createElement(PickedImages, { images: [image(1, null), image(2, 'u2')], onRemove: () => {} }),
    );
    expect(html).toContain('alt="map-1.png"');
    expect(html.match(/aria-label="Uploading…"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Remove the image: map-2.png"');
  });
});

describe('the marks and the actions of the posts', () => {
  it('marks a post the person follows or muted', () => {
    const html = inRouter(
      createElement(PostList, {
        forumId: '10',
        posts: [post({ id: '1', followed: true }), post({ id: '2', muted: true })],
        view: 'list',
        now: NOW,
      }),
    );
    expect(html).toContain('aria-label="Following"');
    expect(html).toContain('aria-label="Muted"');
  });

  it('gives each row a button of its actions only when asked, named after the post', () => {
    const props = { forumId: '10', posts: [post({ id: '1', title: 'Bear Trap' })], now: NOW };
    expect(inRouter(createElement(PostList, { ...props, view: 'list' }))).not.toContain('Post actions');
    for (const view of ['list', 'gallery'] as const) {
      const html = inRouter(createElement(PostList, { ...props, view, onActions: () => {} }));
      expect(html).toContain('aria-label="Post actions: Bear Trap"');
    }
  });

  it('shows the note of the header and its actions', () => {
    const html = inRouter(
      createElement(PostHeader, {
        post: post(),
        forumName: 'town',
        historyFailed: false,
        retrying: false,
        onRetry: () => {},
        note: 'The post is up, but some tags could not be applied.',
        alert: 'Discord refused this change.',
        actions: createElement('button', { type: 'button' }, 'Post options'),
      }),
    );
    expect(html).toMatch(/role="status"[^>]*>The post is up/);
    expect(html).toMatch(/role="alert"[^>]*>Discord refused/);
    expect(html).toContain('Post options');
  });
});
