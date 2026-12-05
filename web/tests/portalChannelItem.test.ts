import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PortalChannelOption } from '@api/admin';
import { PortalChannelItem } from '@admin/pages/portalChannels/PortalChannelItem';

const option = (over: Partial<PortalChannelOption> = {}): PortalChannelOption => ({
  id: '31',
  name: 'guides',
  kind: 'forum',
  linked: false,
  linkedAt: null,
  botCanLink: true,
  suggestions: false,
  loading: null,
  ...over,
});
const html = (channel: PortalChannelOption) =>
  renderToStaticMarkup(
    createElement(
      'ul',
      null,
      createElement(PortalChannelItem, { channel, busy: false, onLink: () => {}, onUnlink: () => {} }),
    ),
  );
/** The opening tag of the switch. */
const switchOf = (markup: string) => /<button[^>]*role="switch"[^>]*>/.exec(markup)?.[0] ?? '';

describe('a row of Portal channels', () => {
  it('names a forum and a media channel with a badge', () => {
    expect(html(option())).toContain('>Forum<');
    expect(html(option({ kind: 'media', name: 'screenshots' }))).toContain('>Media<');
    expect(html(option({ kind: 'text', name: 'general' }))).not.toMatch(/>(Forum|Media|Announcements)</);
  });

  it('switches #suggestions off and says why, to a screen reader too', () => {
    const markup = html(option({ name: 'suggestions', suggestions: true }));
    const toggle = switchOf(markup);
    expect(toggle).toContain('disabled=""');
    expect(toggle).toContain('aria-describedby="portal-channel-hint-31"');
    expect(markup).toContain('id="portal-channel-hint-31"');
    expect(markup).toContain('Shown in the portal by Suggestions.');
  });

  it('says how far the posts of a forum are loaded, as a status', () => {
    expect(html(option({ linked: true, loading: { done: 340, total: 1000 } }))).toMatch(
      /role="status"[^>]*>Loading posts: 340\/1000</,
    );
  });

  it('lets the Admin switch a channel the bot can link, with nothing to explain', () => {
    const toggle = switchOf(html(option({ kind: 'text', name: 'general' })));
    expect(toggle).not.toContain('disabled');
    expect(toggle).not.toContain('aria-describedby');
  });
});
