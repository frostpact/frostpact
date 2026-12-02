import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { adminEnv } from '../helpers/adminEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/** A build of web/ as Vite writes it: the entry pages with the default name, its favicon and the manifest file of an old build. */
function build(): string {
  const root = mkdtempSync(join(tmpdir(), 'web-build-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const page = (area: string) =>
    [
      '<!doctype html>',
      '<html lang="en">',
      '  <head>',
      '    <meta charset="UTF-8" />',
      '    <meta name="brand" content="Frostpact" />',
      `    <title>Frostpact ${area}</title>`,
      '  </head>',
      '  <body><div id="root"></div></body>',
      '</html>',
    ].join('\n');
  writeFileSync(join(root, 'admin.html'), page('Admin'));
  writeFileSync(join(root, 'portal.html'), page('Portal'));
  writeFileSync(join(root, 'favicon.svg'), '<svg id="build"/>');
  mkdirSync(join(root, 'portal'));
  writeFileSync(join(root, 'portal', 'manifest.webmanifest'), '{"name":"old"}');
  return root;
}

const BRAND = 'Ice & Fire';

describe('the name of the installation in the pages', () => {
  it('gives the panel its title and its meta', async () => {
    const e = await adminEnv(db, { webRoot: build(), brand: BRAND });
    const res = await e.app.request('/admin/login');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<title>Ice &amp; Fire Admin</title>');
    expect(html).toContain('<meta name="brand" content="Ice &amp; Fire" />');
  });

  it('gives the portal its title and its meta', async () => {
    const e = await portalEnv(db, { webRoot: build(), brand: BRAND });
    const html = await (await e.portalGet('/portal/signin')).text();
    expect(html).toContain('<title>Ice &amp; Fire Portal</title>');
    expect(html).toContain('<meta name="brand" content="Ice &amp; Fire" />');
  });

  it('generates the manifest of the portal, never the file of an old build', async () => {
    const e = await portalEnv(db, { webRoot: build(), brand: BRAND });
    const res = await e.portalGet('/portal/manifest.webmanifest');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/manifest+json');
    expect(res.headers.get('Cache-Control')).toBe('no-cache, no-transform');
    expect(await res.json()).toEqual({
      name: 'Ice & Fire Portal',
      short_name: 'Ice & Fire',
      start_url: '/portal/',
      scope: '/portal/',
      display: 'standalone',
      background_color: '#0B2E4F',
      theme_color: '#0B2E4F',
      icons: [
        { src: '/portal/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/portal/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/portal/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    });
  });

  it('serves the manifest without a build too', async () => {
    const e = await portalEnv(db, { brand: BRAND });
    expect((await e.portalGet('/portal/manifest.webmanifest')).status).toBe(200);
  });
});

describe('the icons of the installation', () => {
  function brandFolder(): string {
    const dir = mkdtempSync(join(tmpdir(), 'brand-dir-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'favicon.svg'), '<svg id="installation"/>');
    return dir;
  }

  it('serves the favicon of the brand folder in the panel, and the one of the build without it', async () => {
    const own = await adminEnv(db, { webRoot: build(), brandDir: brandFolder() });
    const res = await own.app.request('/favicon.svg');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<svg id="installation"/>');
    const empty = mkdtempSync(join(tmpdir(), 'brand-dir-'));
    onTestFinished(() => rmSync(empty, { recursive: true, force: true }));
    await truncateAll(db);
    const fallback = await adminEnv(db, { webRoot: build(), brandDir: empty });
    expect(await (await fallback.app.request('/favicon.svg')).text()).toBe('<svg id="build"/>');
  });

  it('serves the favicon of the brand folder in the portal, and the one of the build without it', async () => {
    const own = await portalEnv(db, { webRoot: build(), brandDir: brandFolder() });
    expect(await (await own.portalGet('/favicon.svg')).text()).toBe('<svg id="installation"/>');
    const empty = mkdtempSync(join(tmpdir(), 'brand-dir-'));
    onTestFinished(() => rmSync(empty, { recursive: true, force: true }));
    await truncateAll(db);
    const fallback = await portalEnv(db, { webRoot: build(), brandDir: empty });
    expect(await (await fallback.portalGet('/favicon.svg')).text()).toBe('<svg id="build"/>');
  });
});
