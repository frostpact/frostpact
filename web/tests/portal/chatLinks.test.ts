import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PortalEmbed } from '@api/portal';
import { translate } from '@portal/i18n';
import Markdown from '@portal/lib/MarkdownText';
import EmbedCard from '@portal/pages/chat/EmbedCard';

const NAMES = { users: {}, roles: {}, channels: {} };
const NEW_TAB = translate('en', 'attribution.newTab');

/** Every <a> of a piece of markup: its href, its target, the text on screen and the text for a screen reader only. */
function links(html: string) {
  return [...html.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)].map((m) => ({
    href: /href="([^"]*)"/.exec(m[1]!)?.[1] ?? null,
    target: /target="([^"]*)"/.exec(m[1]!)?.[1] ?? null,
    shown: m[2]!.replaceAll(/<span class="sr-only">.*?<\/span>/g, '').replaceAll(/<[^>]+>/g, ''),
    hidden: /<span class="sr-only">(.*?)<\/span>/.exec(m[2]!)?.[1] ?? null,
  }));
}

const embed = (over: Partial<PortalEmbed> = {}): PortalEmbed => ({
  title: 'Rally tonight',
  description: 'Map: [here](https://example.org/map)',
  url: 'https://example.org/rally',
  color: null,
  fields: [{ name: 'Guide', value: 'https://example.org/guide', inline: false }],
  footer: null,
  image: null,
  ...over,
});

describe('the links of the chat, which open in a new tab', () => {
  it('say so to a screen reader in a message', () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        content: 'see [the site](https://example.org/a) and https://example.org/b',
        names: NAMES,
      }),
    );
    expect(links(html)).toEqual([
      { href: 'https://example.org/a', target: '_blank', shown: 'the site', hidden: NEW_TAB },
      { href: 'https://example.org/b', target: '_blank', shown: 'https://example.org/b', hidden: NEW_TAB },
    ]);
  });

  it('say so in the title, the text and the fields of a card', () => {
    const html = renderToStaticMarkup(
      createElement(EmbedCard, { embed: embed(), names: NAMES, attachments: [] }),
    );
    expect(links(html)).toEqual([
      { href: 'https://example.org/rally', target: '_blank', shown: 'Rally tonight', hidden: NEW_TAB },
      { href: 'https://example.org/map', target: '_blank', shown: 'here', hidden: NEW_TAB },
      {
        href: 'https://example.org/guide',
        target: '_blank',
        shown: 'https://example.org/guide',
        hidden: NEW_TAB,
      },
    ]);
  });

  it('uses the text of the catalog, which every language has', () => {
    expect(NEW_TAB).toBe(' (opens in a new tab)');
  });
});
