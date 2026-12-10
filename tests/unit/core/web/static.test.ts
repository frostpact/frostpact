import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { BrandedPage } from '../../../../src/core/web/brand.ts';
import { spaStatic } from '../../../../src/core/web/static.ts';

/** admin.html as Vite writes it: the default name of the sources. */
const ENTRY = [
  '<!doctype html>',
  '<html lang="en">',
  '  <head>',
  '    <meta charset="UTF-8" />',
  '    <meta name="brand" content="Frostpact" />',
  '    <title>Frostpact Admin</title>',
  '  </head>',
  '  <body></body>',
  '</html>',
].join('\n');

function build(): string {
  const root = mkdtempSync(join(tmpdir(), 'web-build-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'admin.html'), ENTRY);
  writeFileSync(join(root, 'theme-init.js'), 'void 0;');
  writeFileSync(join(root, 'assets', 'admin-abc123.js'), 'console.log(1);');
  writeFileSync(join(root, '.secret'), 'nope');
  writeFileSync(join(root, 'portal.webmanifest'), '{}');
  writeFileSync(join(root, 'THIRD-PARTY-NOTICES.txt'), 'react@19: MIT');
  return root;
}
/** A name of an installation other than the default: the page carries it, not the default. */
const BRANDED: BrandedPage = { brand: 'Acme', title: 'Acme Admin', base: '/' };
function app(root: string, page: BrandedPage = BRANDED) {
  return new Hono()
    .use(spaStatic({ root, prefix: '/admin', entry: 'admin.html', page }))
    .get('*', (c) => c.text('next', 404));
}

describe('spaStatic', () => {
  const root = build();

  it('serves hashed assets for a year, compressible, and the other files with no-cache, never transformed', async () => {
    const asset = await app(root).request('/assets/admin-abc123.js');
    expect(asset.status).toBe(200);
    expect(asset.headers.get('Content-Type')).toBe('text/javascript; charset=utf-8');
    expect(asset.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(await asset.text()).toBe('console.log(1);');
    const theme = await app(root).request('/theme-init.js');
    expect(theme.headers.get('Cache-Control')).toBe('no-cache, no-transform');
  });

  it('serves the third-party notices of the build as plain text at the root of the host', async () => {
    const res = await app(root).request('/THIRD-PARTY-NOTICES.txt');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(await res.text()).toBe('react@19: MIT');
  });

  it('serves a web manifest with its own type', async () => {
    const res = await app(root).request('/portal.webmanifest');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/manifest+json');
  });

  it('answers every path of the area with its HTML, with the name of the installation', async () => {
    for (const path of ['/admin', '/admin/', '/admin/members/123', '/admin/login?error=denied']) {
      const res = await app(root).request(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
      expect(res.headers.get('Cache-Control')).toBe('no-cache, no-transform');
      const html = await res.text();
      expect(html).toContain('<title>Acme Admin</title>');
      expect(html).toContain('<base href="/" />');
      expect(html).toContain('<meta name="brand" content="Acme" />');
      expect(html).not.toContain('Frostpact');
    }
  });

  it('writes the name in the entry asked by its own path too, and counts its bytes', async () => {
    const res = await app(root, { brand: 'Лёд', title: 'Лёд Admin', base: '/' }).request('/admin.html');
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('<title>Лёд Admin</title>');
    expect(body).toContain('<base href="/" />');
    expect(body).toContain('<meta name="brand" content="Лёд" />');
    expect(res.headers.get('Content-Length')).toBe(String(Buffer.byteLength(body)));
    expect(res.headers.get('Cache-Control')).toBe('no-cache, no-transform');
  });

  it('leaves missing files, other paths, dot files and escapes from the root to the next handler', async () => {
    for (const path of [
      '/assets/missing.js',
      '/other',
      '/.secret',
      '/assets/%2e%2e/%2e%2e/etc/passwd',
      '/assets/%E0%A4%A',
    ]) {
      const res = await app(root).request(path);
      expect(res.status, path).toBe(404);
      expect(await res.text()).toBe('next');
    }
  });

  it('answers HEAD without a body and ignores other methods', async () => {
    const head = await app(root).request('/admin/overview', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    expect((await app(root).request('/admin/overview', { method: 'POST' })).status).toBe(404);
  });

  it('serves nothing when the build is missing', async () => {
    expect((await app(join(root, 'none')).request('/admin/overview')).status).toBe(404);
  });
});
