import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PortalChatLink } from '@admin/layout/PortalChatLink';
import { PortalChatNote } from '@admin/pages/portalChannels/PortalChatNote';

const H = ' (opens in a new tab)';
const URL_ = 'https://portal.example.org/portal/chat';

/** Every <a> of a piece of markup: its attributes, the visible text and the hidden one. */
function links(html: string) {
  return [...html.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)].map((m) => {
    const attr = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(m[1]!)?.[1] ?? null;
    return {
      href: attr('href'),
      target: attr('target'),
      rel: attr('rel'),
      title: attr('title'),
      label: attr('aria-label'),
      text: m[2]!.replaceAll(/<span class="sr-only">.*?<\/span>/g, '').replaceAll(/<[^>]+>/g, ''),
      hidden: /<span class="sr-only">(.*?)<\/span>/.exec(m[2]!)?.[1] ?? null,
    };
  });
}

describe('the "Portal chat" entry of the sidebar', () => {
  const render = (url: string | null, collapsed: boolean) =>
    renderToStaticMarkup(createElement(PortalChatLink, { url, collapsed, className: 'x' }));

  it('links the chat of the portal in a new tab', () => {
    expect(links(render(URL_, false))).toEqual([
      {
        href: URL_,
        target: '_blank',
        rel: 'noopener noreferrer',
        title: null,
        label: null,
        text: 'Portal chat',
        hidden: H,
      },
    ]);
    expect(render(URL_, false)).toContain('text-ink/70');
  });

  it('shows only the icon, with a title and a label, in the closed bar', () => {
    const [a] = links(render(URL_, true));
    expect(a).toMatchObject({
      href: URL_,
      target: '_blank',
      rel: 'noopener noreferrer',
      title: 'Portal chat',
      label: `Portal chat${H}`,
      text: '',
      hidden: null,
    });
  });

  it('is not there without an address', () => {
    expect(render(null, false)).toBe('');
    expect(render(null, true)).toBe('');
  });
});

describe('the note on the Portal channels page', () => {
  const render = (url: string | null) => renderToStaticMarkup(createElement(PortalChatNote, { url }));

  it('says where to read and write, with the link in a new tab', () => {
    const html = render(URL_);
    expect(html).toContain(
      'These are the Discord channels shown in the portal. To read and write in them, open the ',
    );
    expect(links(html)).toEqual([
      {
        href: URL_,
        target: '_blank',
        rel: 'noopener noreferrer',
        title: null,
        label: null,
        text: 'portal chat',
        hidden: H,
      },
    ]);
  });

  it('is not there without an address', () => {
    expect(render(null)).toBe('');
  });
});
