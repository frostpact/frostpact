import { describe, expect, it } from 'vitest';
import { brandPage, escapeHtml } from '../../../../src/core/web/brand.ts';

/** An entry page as Vite writes it: the default name of the sources. */
const SOURCE = [
  '<!doctype html>',
  '<html lang="en">',
  '  <head>',
  '    <base href="/" />',
  '    <meta charset="UTF-8" />',
  '    <meta name="brand" content="Frostpact" />',
  '    <title>Frostpact Admin</title>',
  '  </head>',
  '  <body><div id="root"></div></body>',
  '</html>',
].join('\n');

describe('the entry pages with the name of the installation', () => {
  it('writes the title and the meta of the installation in place of the defaults of the sources', () => {
    const html = brandPage(SOURCE, { brand: 'Icefall', title: 'Icefall Admin', base: '/' });
    expect(html).toContain('    <meta name="brand" content="Icefall" />\n    <title>Icefall Admin</title>\n');
    expect(html).toContain('<base href="/" />');
    expect(html).not.toContain('Frostpact');
  });

  it('escapes the five characters that end an HTML text or attribute', () => {
    expect(escapeHtml(`a&b<c>d"e'f`)).toBe('a&amp;b&lt;c&gt;d&quot;e&#39;f');
    const html = brandPage(SOURCE, { brand: 'Ice & "Fire" <3', title: 'Ice & "Fire" <3 Admin', base: '/' });
    expect(html).toContain('<meta name="brand" content="Ice &amp; &quot;Fire&quot; &lt;3" />');
    expect(html).toContain('<title>Ice &amp; &quot;Fire&quot; &lt;3 Admin</title>');
    expect(html.match(/<meta name="brand"/g)).toHaveLength(1);
  });

  it('keeps a $ pattern of a name as it is', () => {
    const html = brandPage(SOURCE, { brand: "A$&B$'", title: "A$&B$' Portal", base: '/' });
    expect(html).toContain('<meta name="brand" content="A$&amp;B$&#39;" />');
    expect(html).toContain('<title>A$&amp;B$&#39; Portal</title>');
  });

  it('adds the meta before </head> when the page has none, and keeps one title', () => {
    const html = brandPage(SOURCE.replace('    <meta name="brand" content="Frostpact" />\n', ''), {
      brand: 'Icefall',
      title: 'Icefall Admin',
      base: '/',
    });
    expect(html).toContain('<meta name="brand" content="Icefall" />\n  </head>');
    expect(html.match(/<title>/g)).toHaveLength(1);
  });

  it('writes the base path escaped, in place of the <base> of the source, and only once', () => {
    const html = brandPage(SOURCE, { brand: 'Icefall', title: 'Icefall Admin', base: '/s/a&b/' });
    expect(html).toContain('<base href="/s/a&amp;b/" />');
    expect(html.match(/<base /g)).toHaveLength(1);
  });

  it('adds the <base> right after <head> when the page has none', () => {
    const html = brandPage(SOURCE.replace('    <base href="/" />\n', ''), {
      brand: 'Icefall',
      title: 'Icefall Admin',
      base: '/panel/',
    });
    expect(html).toContain('<head>\n    <base href="/panel/" />\n    <meta charset="UTF-8" />');
    expect(html.match(/<base /g)).toHaveLength(1);
  });
});

describe('the addresses of the hosting platform in an entry page', () => {
  const page = { brand: 'Icefall', title: 'Icefall Admin', base: '/' };

  it('writes the sign-in and sign-out metas before </head> when the page carries them', () => {
    const html = brandPage(SOURCE, {
      ...page,
      signIn: 'https://example.org/auth/sign-in?to=https%3A%2F%2Fexample.org%2Fs%2Fa',
      signOut: 'https://example.org/auth/sign-out',
    });
    expect(html).toContain(
      '<meta name="sign-in" content="https://example.org/auth/sign-in?to=https%3A%2F%2Fexample.org%2Fs%2Fa" />',
    );
    expect(html).toContain('<meta name="sign-out" content="https://example.org/auth/sign-out" />\n  </head>');
  });

  it('writes only the one it was given, and none by default', () => {
    expect(brandPage(SOURCE, page)).not.toContain('name="sign-');
    const html = brandPage(SOURCE, { ...page, signIn: 'https://example.org/in' });
    expect(html).toContain('<meta name="sign-in"');
    expect(html).not.toContain('name="sign-out"');
  });

  it('escapes the addresses', () => {
    const html = brandPage(SOURCE, { ...page, signIn: 'https://example.org/in?a=1&b="2"' });
    expect(html).toContain(
      '<meta name="sign-in" content="https://example.org/in?a=1&amp;b=&quot;2&quot;" />',
    );
  });
});
