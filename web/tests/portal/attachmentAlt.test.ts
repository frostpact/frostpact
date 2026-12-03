import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PortalAttachment, PortalEmbed } from '@api/portal';
import { attachmentAlt } from '@portal/lib/chatView';
import Attachments from '@portal/pages/chat/Attachments';
import EmbedCard from '@portal/pages/chat/EmbedCard';

const NAMES = { users: {}, roles: {}, channels: {} };

const image = (over: Partial<PortalAttachment> = {}): PortalAttachment => ({
  id: '1',
  name: 'map.png',
  size: 100,
  image: true,
  width: 10,
  height: 10,
  url: '/media/a/1/1',
  alt: null,
  ...over,
});

/** The alt of every <img> and the aria-label of every button of a piece of markup, in order. */
const alts = (html: string) => [...html.matchAll(/<img\b[^>]*\balt="([^"]*)"/g)].map((m) => m[1]);
const buttons = (html: string) =>
  [...html.matchAll(/<button\b[^>]*\baria-label="([^"]*)"/g)].map((m) => m[1]);

describe('the text alternative of the images of the chat', () => {
  it('is the alt text written on Discord, else the name of the file', () => {
    expect(attachmentAlt(image({ alt: 'The map of the rally' }))).toBe('The map of the rally');
    expect(attachmentAlt(image())).toBe('map.png');
    expect(attachmentAlt(image({ alt: '   ' }))).toBe('map.png');
  });

  it('is on the thumbnail and in the name of the button that opens the image', () => {
    const html = renderToStaticMarkup(
      createElement(Attachments, {
        attachments: [image({ alt: 'The map of the rally' }), image({ id: '2', name: 'plain.png' })],
      }),
    );
    expect(alts(html)).toEqual(['The map of the rally', 'plain.png']);
    expect(buttons(html)).toEqual(['Open the image: The map of the rally', 'Open the image: plain.png']);
  });

  it('is on the image of a card, which is one of the attachments of the message', () => {
    const embed: PortalEmbed = {
      title: 'Thank you!',
      description: null,
      url: null,
      color: null,
      fields: [],
      footer: null,
      image: '/media/a/1/1',
    };
    const described = renderToStaticMarkup(
      createElement(EmbedCard, {
        embed,
        names: NAMES,
        attachments: [image({ alt: 'Thank you! Three coffee mugs.' })],
      }),
    );
    expect(alts(described)).toEqual(['Thank you! Three coffee mugs.']);
    expect(buttons(described)).toEqual(['Open the image: Thank you! Three coffee mugs.']);
    // Without an alt text the image stays decorative: the card already says what it shows.
    const bare = renderToStaticMarkup(
      createElement(EmbedCard, { embed, names: NAMES, attachments: [image()] }),
    );
    expect(alts(bare)).toEqual(['']);
    expect(buttons(bare)).toEqual(['Open the image']);
  });
});
