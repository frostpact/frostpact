import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { PortalWritingDraft } from '@api/portal';
import { UpdateResult } from '@portal/pages/forums/UpdateWithAi';

const draft = (over: Partial<PortalWritingDraft>): PortalWritingDraft => ({
  id: 'd1',
  kind: 'update',
  forumId: '9',
  postId: '31',
  language: 'en',
  title: null,
  tagIds: [],
  messages: ['One', 'Two, changed', 'Three'],
  changes: [],
  questions: [],
  current: ['One', 'Two', 'Three'],
  saveable: true,
  currentFiles: [false, true, false],
  expiresAt: '2026-12-07T10:00:00.000Z',
  ...over,
});

const html = (d: PortalWritingDraft) =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(UpdateResult, { forumId: '9', postId: '31', draft: d, onClose: () => undefined }),
    ),
  );

/** The sections (one per message) of the comparison. */
const sections = (markup: string) => markup.split('<section').slice(1);

describe('the comparison of an update with AI', () => {
  it('marks, in words, only the messages of the post that have images', () => {
    const rows = sections(html(draft({})));
    const marked = rows.map((r) => r.includes('Has images'));
    expect(marked.slice(0, 3)).toEqual([false, true, false]);
    expect(rows[1]).toContain('aria-hidden="true"');
  });

  it('marks nothing when the post cannot be read', () => {
    expect(html(draft({ currentFiles: null, saveable: false }))).not.toContain('Has images');
  });

  // Defensive: with images in the post the server keeps the same number of messages (else `currentFiles` is null),
  // so a removed or added message with images does not come from it; the page must still not misreport one.
  it('marks the message that Save would remove, and leaves the added ones unmarked', () => {
    const removed = html(
      draft({
        messages: ['One', 'Two'],
        current: ['One', 'Two', 'Three'],
        currentFiles: [false, false, true],
      }),
    );
    expect(sections(removed).map((r) => r.includes('Has images'))).toEqual([false, false, true]);
    const added = html(
      draft({ messages: ['One', 'Two', 'Three', 'Four'], currentFiles: [false, true, false] }),
    );
    expect(sections(added)[3]).not.toContain('Has images');
  });
});
