import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_BRAND, setBrand } from '@shared/lib/brand';
import { LICENSE_URL, PROJECT_URL, SOURCE_URL, SUPPORT_URL } from '@shared/lib/project';
import { PoweredBy } from '@shared/ui/PoweredBy';
import { SupportLink } from '@admin/layout/SupportLink';
import { translate } from '@portal/i18n';
import { LANGUAGES, loadEveryCatalog } from './portal/catalogs';

const H = ' (opens in a new tab)';

loadEveryCatalog();

/** The text of markup: React escapes the apostrophe of a French text, for one. */
const unescape = (html: string) =>
  html
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');

/** Every <a> of a piece of markup: its href, target, rel and text. */
function links(html: string) {
  return [...html.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)].map((m) => {
    const attr = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(m[1]!)?.[1] ?? null;
    return {
      href: attr('href'),
      target: attr('target'),
      rel: attr('rel'),
      text: unescape(m[2]!.replaceAll(/<span class="sr-only">.*?<\/span>/g, '').replaceAll(/<[^>]+>/g, '')),
      hidden: unescape(/<span class="sr-only">(.*?)<\/span>/.exec(m[2]!)?.[1] ?? '') || null,
    };
  });
}

describe('the attribution to Frostpact', () => {
  afterEach(() => setBrand(DEFAULT_BRAND));

  it('keeps the four addresses of the project', () => {
    expect(PROJECT_URL).toBe('https://frostpact.com');
    expect(SOURCE_URL).toBe('https://github.com/frostpact/frostpact');
    expect(LICENSE_URL).toBe('https://github.com/frostpact/frostpact/blob/main/LICENSE');
    expect(SUPPORT_URL).toBe('https://ko-fi.com/frostpact');
  });

  it('links the project, the source code and the license, each in a new tab', () => {
    const html = renderToStaticMarkup(createElement(PoweredBy));
    expect(links(html)).toEqual([
      { href: PROJECT_URL, target: '_blank', rel: 'noopener noreferrer', text: 'Frostpact', hidden: H },
      { href: SOURCE_URL, target: '_blank', rel: 'noopener noreferrer', text: 'Source code', hidden: H },
      { href: LICENSE_URL, target: '_blank', rel: 'noopener noreferrer', text: 'AGPL-3.0', hidden: H },
    ]);
    expect(html).toContain('Powered by <a');
    // Each link says it opens in a new tab; they show as links at rest, in a colour that keeps 4.5:1 in the light theme.
    expect(links(html).map((l) => l.hidden)).toEqual(Array(3).fill(' (opens in a new tab)'));
    expect(html.match(/class="[^"]*\bunderline\b/g)).toHaveLength(3);
    expect(html).toContain('text-ink/70');
    expect(html).not.toContain('text-ink-muted');
  });

  it('names Frostpact whatever the name of the installation is', () => {
    setBrand('Icefall');
    const html = renderToStaticMarkup(createElement(PoweredBy));
    expect(html).toContain('Frostpact');
    expect(html).not.toContain('Icefall');
  });

  it.each(LANGUAGES)('shows the texts of the portal catalog in %s', (lang) => {
    const html = renderToStaticMarkup(
      createElement(PoweredBy, {
        poweredBy: translate(lang, 'attribution.poweredBy'),
        source: translate(lang, 'attribution.source'),
        license: translate(lang, 'attribution.license'),
        newTab: translate(lang, 'attribution.newTab'),
      }),
    );
    const shown = links(html);
    expect(shown.map((l) => l.href)).toEqual([PROJECT_URL, SOURCE_URL, LICENSE_URL]);
    expect(shown[0]!.text).toBe('Frostpact');
    expect(shown[1]!.text).toBe(translate(lang, 'attribution.source'));
    expect(shown[2]!.text).toBe(translate(lang, 'attribution.license'));
    expect(html).toContain(translate(lang, 'attribution.poweredBy'));
    expect(shown.map((l) => l.hidden)).toEqual(Array(3).fill(translate(lang, 'attribution.newTab')));
    expect(translate(lang, 'attribution.newTab').trim().length).toBeGreaterThan(0);
  });

  it('puts the heart link of the sidebar on the support page, with the title when the bar is closed', () => {
    const open = renderToStaticMarkup(createElement(SupportLink, { collapsed: false, className: 'row' }));
    expect(links(open)).toEqual([
      {
        href: SUPPORT_URL,
        target: '_blank',
        rel: 'noopener noreferrer',
        text: 'Support Frostpact',
        hidden: H,
      },
    ]);
    expect(open).toContain('<span class="sr-only"> (opens in a new tab)</span>');
    expect(open).toContain('text-ink/70');
    expect(open).toContain('<svg');
    const closed = renderToStaticMarkup(createElement(SupportLink, { collapsed: true, className: 'row' }));
    expect(closed).toContain('title="Support Frostpact"');
    expect(closed).toContain('aria-label="Support Frostpact (opens in a new tab)"');
    expect(links(closed)[0]!.text).toBe('');
    expect(closed).toContain('<svg');
  });
});
