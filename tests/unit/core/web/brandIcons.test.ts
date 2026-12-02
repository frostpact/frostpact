import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Logger } from '../../../../src/core/logger.ts';
import { BRAND_ICON_FILES, brandIcons, readBrandIcon } from '../../../../src/core/web/brandIcons.ts';

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'brand-icons-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup(dir: string | null) {
  const warn = vi.fn();
  const app = new Hono();
  app.use(brandIcons({ dir, logger: { warn } as unknown as Logger }));
  app.all('*', (c) => c.text('fallback'));
  return { app, warn };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

describe('brandIcons', () => {
  it('serves the file of the folder with its type and no-cache', async () => {
    const dir = folder();
    writeFileSync(join(dir, 'icon-192.png'), PNG);
    const res = await setup(dir).app.request('/portal/icon-192.png');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('Cache-Control')).toBe('no-cache, no-transform');
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it('reads the file at every request', async () => {
    const dir = folder();
    const { app } = setup(dir);
    writeFileSync(join(dir, 'icon-192.png'), PNG);
    await app.request('/portal/icon-192.png');
    writeFileSync(join(dir, 'icon-192.png'), Buffer.from([9, 9]));
    const res = await app.request('/portal/icon-192.png');
    expect([...Buffer.from(await res.arrayBuffer())]).toEqual([9, 9]);
  });

  it('passes on when the file is missing', async () => {
    const res = await setup(folder()).app.request('/favicon.svg');
    expect(await res.text()).toBe('fallback');
  });

  it('passes on with no folder', async () => {
    for (const f of BRAND_ICON_FILES) {
      const res = await setup(null).app.request(f.path);
      expect(await res.text()).toBe('fallback');
    }
  });

  it('never serves a path outside the closed list', async () => {
    const dir = folder();
    writeFileSync(join(dir, 'icon-192.png'), PNG);
    writeFileSync(join(dir, 'config.yaml'), 'secret: 1');
    writeFileSync(join(dir, 'x'), 'secret: 2');
    writeFileSync(join(dir, 'icon-1024.png'), PNG);
    const { app } = setup(dir);
    for (const p of [
      '/portal/icon-1024.png',
      '/portal/../config.yaml',
      '/favicon.svg/../x',
      '/portal/icon-192.png/x',
    ]) {
      const res = await app.request(p);
      expect(await res.text(), p).toBe('fallback');
    }
  });

  it('ignores a folder or a file over 1 MB, with one warn per file', async () => {
    const dir = folder();
    mkdirSync(join(dir, 'favicon.svg'));
    writeFileSync(join(dir, 'icon-512.png'), Buffer.alloc(1024 * 1024 + 1));
    const { app, warn } = setup(dir);
    for (const p of ['/favicon.svg', '/favicon.svg', '/portal/icon-512.png', '/portal/icon-512.png']) {
      expect(await (await app.request(p)).text(), p).toBe('fallback');
    }
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.map((c) => (c[0] as { file: string }).file)).toEqual([
      join(dir, 'favicon.svg'),
      join(dir, 'icon-512.png'),
    ]);
  });

  it('ignores an empty file, with one warn, and passes on to the build', async () => {
    const dir = folder();
    const file = join(dir, 'icon-192.png');
    writeFileSync(file, Buffer.alloc(0));
    const { app, warn } = setup(dir);
    for (let i = 0; i < 2; i++) {
      expect(await (await app.request('/portal/icon-192.png')).text()).toBe('fallback');
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toEqual({ file });
    expect(warn.mock.calls[0]?.[1]).toContain('empty');
    expect(await readBrandIcon(dir, 'icon-192.png')).toBeNull();
  });

  it('serves a file of exactly 1 MB', async () => {
    const dir = folder();
    writeFileSync(join(dir, 'icon-512.png'), Buffer.alloc(1024 * 1024));
    const res = await setup(dir).app.request('/portal/icon-512.png');
    expect(res.status).toBe(200);
  });

  it('answers HEAD without a body', async () => {
    const dir = folder();
    writeFileSync(join(dir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const res = await setup(dir).app.request('/favicon.svg', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(await res.text()).toBe('');
  });

  it('does not answer a POST', async () => {
    const dir = folder();
    writeFileSync(join(dir, 'favicon.svg'), '<svg/>');
    const res = await setup(dir).app.request('/favicon.svg', { method: 'POST' });
    expect(await res.text()).toBe('fallback');
  });

  it.skipIf(process.getuid?.() === 0)('warns once and passes on for an unreadable file', async () => {
    const dir = folder();
    const file = join(dir, 'favicon.svg');
    writeFileSync(file, '<svg/>');
    chmodSync(file, 0o000);
    const { app, warn } = setup(dir);
    for (let i = 0; i < 2; i++) expect(await (await app.request('/favicon.svg')).text()).toBe('fallback');
    expect(warn).toHaveBeenCalledTimes(1);
    expect((warn.mock.calls[0]?.[0] as { file: string }).file).toBe(file);
  });
});

describe('readBrandIcon', () => {
  it('returns the bytes, or null for no folder, a missing file or a missing folder, without a warn', async () => {
    const dir = folder();
    writeFileSync(join(dir, 'icon-192.png'), PNG);
    const warn = vi.fn();
    const logger = { warn } as unknown as Logger;
    expect((await readBrandIcon(dir, 'icon-192.png', logger))?.equals(PNG)).toBe(true);
    expect(await readBrandIcon(null, 'icon-192.png', logger)).toBeNull();
    expect(await readBrandIcon(dir, 'icon-512.png', logger)).toBeNull();
    expect(await readBrandIcon(join(dir, 'nope'), 'icon-192.png', logger)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });
});
