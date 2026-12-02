import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { MiddlewareHandler } from 'hono';
import { brandPage, type BrandedPage } from './brand.ts';

export interface SpaStaticOptions {
  /** The build of web/ (web/dist). */
  root: string;
  /** The path of the area, e.g. /admin: every GET under it that is not a file gets the entry page. */
  prefix: string;
  /** The HTML of the area, e.g. admin.html. */
  entry: string;
  /** The name of the installation and the title of the entry page, written in it at every answer. */
  page: BrandedPage;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/**
 * Hashed build files never change: a year. Everything else (HTML, theme-init.js, favicon) is checked each time.
 * `no-transform` on those only: Cloudflare, in front of the panel, injects its Web Analytics script into HTML pages
 * unless they say no-transform, and the CSP blocks that script. The hashed files go without it: the compress
 * middleware of Hono skips every answer that says no-transform, and the scripts of the build are the largest files.
 */
const IMMUTABLE = 'public, max-age=31536000, immutable';
const REVALIDATE = 'no-cache, no-transform';

/**
 * The files of the web build and the SPA fallback. Only GET and HEAD; a path that
 * leaves the root, a dot file or a bad escape is not found. Without a build (root missing) nothing is served.
 */
export function spaStatic(opts: SpaStaticOptions): MiddlewareHandler {
  const root = resolve(opts.root);
  const fileAt = async (urlPath: string): Promise<string | null> => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {
      return null;
    }
    if (decoded.includes('\0') || decoded.split('/').some((part) => part.startsWith('.'))) return null;
    const full = resolve(root, `.${decoded}`);
    if (!full.startsWith(root + sep)) return null;
    try {
      return (await stat(full)).isFile() ? full : null;
    } catch {
      return null;
    }
  };
  const send = async (full: string, cache: string, head: boolean) => {
    const body = await readFile(full);
    const headers = {
      'Content-Type': TYPES[extname(full)] ?? 'application/octet-stream',
      'Content-Length': String(body.length),
      'Cache-Control': cache,
    };
    return new Response(head ? null : body, { status: 200, headers });
  };
  const entryFile = resolve(root, opts.entry);
  /** The entry page with the name of the installation, asked by its path or as the fallback of the area. */
  const sendEntry = async (full: string, head: boolean) => {
    const body = Buffer.from(brandPage(await readFile(full, 'utf8'), opts.page));
    const headers = {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': String(body.length),
      'Cache-Control': REVALIDATE,
    };
    return new Response(head ? null : body, { status: 200, headers });
  };
  return async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return next();
    const path = c.req.path;
    const head = c.req.method === 'HEAD';
    const file = await fileAt(path);
    if (file === entryFile) return sendEntry(file, head);
    if (file) return send(file, path.startsWith('/assets/') ? IMMUTABLE : REVALIDATE, head);
    if (path === opts.prefix || path.startsWith(`${opts.prefix}/`)) {
      const entry = await fileAt(`/${opts.entry}`);
      if (entry) return sendEntry(entry, head);
    }
    return next();
  };
}
