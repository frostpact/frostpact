import { describe, expect, it } from 'vitest';
import { parseMarkdown, type MdNode } from '@portal/lib/markdown';

const KNOWN = new Set([
  'text',
  'br',
  'b',
  'i',
  'u',
  's',
  'spoiler',
  'code',
  'codeblock',
  'quote',
  'heading',
  'subtext',
  'link',
  'user',
  'role',
  'channel',
  'everyone',
  'here',
  'emoji',
  'time',
]);

/** Parses and checks that no node is HTML and every link is http(s). */
function safe(src: string): MdNode[] {
  const nodes = parseMarkdown(src);
  const walk = (list: MdNode[]) => {
    for (const n of list) {
      expect(KNOWN.has(n.t), n.t).toBe(true);
      if (n.t === 'link') expect(n.href).toMatch(/^https?:\/\//i);
      if ('c' in n) walk(n.c);
    }
  };
  walk(nodes);
  return nodes;
}

describe('the markdown of Discord in the portal (no HTML gets through)', () => {
  it('keeps HTML and unsafe links as text', () => {
    expect(safe('**hi** <script>alert(1)</script>')).toEqual([
      { t: 'b', c: [{ t: 'text', v: 'hi' }] },
      { t: 'text', v: ' <script>alert(1)</script>' },
    ]);
    expect(safe('[x](javascript:alert(1))')).toEqual([{ t: 'text', v: '[x](javascript:alert(1))' }]);
    expect(safe('<img src=x onerror=alert(1)>')).toEqual([{ t: 'text', v: '<img src=x onerror=alert(1)>' }]);
  });

  it('reads links, mentions, emoji and timestamps', () => {
    expect(safe('[site](https://elm.example/a)')).toEqual([
      { t: 'link', href: 'https://elm.example/a', c: [{ t: 'text', v: 'site' }] },
    ]);
    expect(safe('go https://a.example/x.')).toEqual([
      { t: 'text', v: 'go ' },
      { t: 'link', href: 'https://a.example/x', c: [{ t: 'text', v: 'https://a.example/x' }] },
      { t: 'text', v: '.' },
    ]);
    expect(
      safe('hi <@200000000000000002> in <#300000000000000001> <@&200000000000000009> @everyone'),
    ).toEqual([
      { t: 'text', v: 'hi ' },
      { t: 'user', id: '200000000000000002' },
      { t: 'text', v: ' in ' },
      { t: 'channel', id: '300000000000000001' },
      { t: 'text', v: ' ' },
      { t: 'role', id: '200000000000000009' },
      { t: 'text', v: ' ' },
      { t: 'everyone' },
    ]);
    expect(safe('<:elm:123456789012345678> <a:wave:123456789012345679>')).toEqual([
      { t: 'emoji', animated: false, name: 'elm', id: '123456789012345678' },
      { t: 'text', v: ' ' },
      { t: 'emoji', animated: true, name: 'wave', id: '123456789012345679' },
    ]);
    expect(safe('<t:1795000000:R>')).toEqual([{ t: 'time', at: 1795000000, style: 'R' }]);
  });

  it('reads the styles, and leaves alone what is not closed or is code', () => {
    expect(safe('`**x**`')).toEqual([{ t: 'code', v: '**x**' }]);
    expect(safe('**a')).toEqual([{ t: 'text', v: '**a' }]);
    expect(safe('\\*not\\*')).toEqual([{ t: 'text', v: '*not*' }]);
    expect(safe('**bold _it_**')).toEqual([
      {
        t: 'b',
        c: [
          { t: 'text', v: 'bold ' },
          { t: 'i', c: [{ t: 'text', v: 'it' }] },
        ],
      },
    ]);
    expect(safe('snake_case_name')).toEqual([{ t: 'text', v: 'snake_case_name' }]);
    expect(safe('||secret|| ~~old~~ __under__')).toEqual([
      { t: 'spoiler', c: [{ t: 'text', v: 'secret' }] },
      { t: 'text', v: ' ' },
      { t: 's', c: [{ t: 'text', v: 'old' }] },
      { t: 'text', v: ' ' },
      { t: 'u', c: [{ t: 'text', v: 'under' }] },
    ]);
  });

  it('reads the blocks', () => {
    expect(safe('```js\nconst a = "<b>";\n```')).toEqual([
      { t: 'codeblock', lang: 'js', v: 'const a = "<b>";' },
    ]);
    expect(safe('> quoted\nplain')).toEqual([
      { t: 'quote', c: [{ t: 'text', v: 'quoted' }] },
      { t: 'text', v: 'plain' },
    ]);
    expect(safe('# Title\n-# small')).toEqual([
      { t: 'heading', level: 1, c: [{ t: 'text', v: 'Title' }] },
      { t: 'subtext', c: [{ t: 'text', v: 'small' }] },
    ]);
    expect(safe('a\nb')).toEqual([{ t: 'text', v: 'a' }, { t: 'br' }, { t: 'text', v: 'b' }]);
    expect(safe('>>> one\ntwo')).toEqual([
      { t: 'quote', c: [{ t: 'text', v: 'one' }, { t: 'br' }, { t: 'text', v: 'two' }] },
    ]);
  });

  it('stays quick on a hostile text of 2000 characters', () => {
    const started = performance.now();
    safe('*'.repeat(2000));
    safe(`${'['.repeat(700)}${']('.repeat(650)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('stays quick on 2000 characters of nested symbols and long unclosed runs', () => {
    const started = performance.now();
    safe('**_~~||'.repeat(285));
    safe('*a'.repeat(1000));
    safe('_a_ '.repeat(500));
    safe(`${'`'.repeat(1000)}${'<'.repeat(1000)}`);
    safe('> '.repeat(1000));
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('keeps a timestamp that Date cannot hold as text', () => {
    expect(safe('<t:9999999999999:R>')).toEqual([{ t: 'text', v: '<t:9999999999999:R>' }]);
    expect(safe('<t:-9999999999999>')).toEqual([{ t: 'text', v: '<t:-9999999999999>' }]);
    expect(safe('<t:8640000000000:R>')).toEqual([{ t: 'time', at: 8640000000000, style: 'R' }]);
  });

  it('never puts a link inside a link', () => {
    expect(safe('[https://a.example](https://b.example)')).toEqual([
      { t: 'link', href: 'https://b.example', c: [{ t: 'text', v: 'https://a.example' }] },
    ]);
    expect(safe('[**x** <https://a.example> https://c.example](https://b.example)')).toEqual([
      {
        t: 'link',
        href: 'https://b.example',
        c: [
          { t: 'b', c: [{ t: 'text', v: 'x' }] },
          { t: 'text', v: ' <https://a.example> https://c.example' },
        ],
      },
    ]);
  });

  it('never produces a link that is not http(s)', () => {
    for (const src of [
      '[x](data:text/html,<b>)',
      '[x](vbscript:run)',
      '[x](JaVaScRiPt:alert(1))',
      '<javascript:alert(1)>',
      '[x](https://ok.example/a) [y](javascript:1) data:text/html,hi',
    ])
      safe(src);
  });
});
