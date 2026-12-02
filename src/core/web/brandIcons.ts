import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { MiddlewareHandler } from 'hono';
import type { Logger } from '../logger.ts';

export interface BrandIconFile {
  /** The path of the icon on the web server. */
  path: string;
  /** The name of the file in the brand folder (config/brand). */
  file: string;
  type: string;
}

/** The closed list of icons an installation can replace. */
export const BRAND_ICON_FILES: readonly BrandIconFile[] = [
  { path: '/favicon.svg', file: 'favicon.svg', type: 'image/svg+xml' },
  { path: '/portal/icon-192.png', file: 'icon-192.png', type: 'image/png' },
  { path: '/portal/icon-512.png', file: 'icon-512.png', type: 'image/png' },
  { path: '/portal/icon-maskable-512.png', file: 'icon-maskable-512.png', type: 'image/png' },
];

const BY_PATH = new Map(BRAND_ICON_FILES.map((f) => [f.path, f]));

/** An icon is a small file: anything bigger is a mistake of whoever installs. */
const MAX_BYTES = 1024 * 1024;

/** The files already reported, one warn each for the life of the process. */
const warned = new Set<string>();

export interface BrandIconsOptions {
  /** The brand folder of the installation (config/brand); null: the icons of the build only. */
  dir: string | null;
  logger?: Logger;
}

/**
 * One icon of the brand folder, or null when there is none to use. A missing file or folder is silent; a folder in
 * place of the file, an empty file, a file over 1 MB or an unreadable one (permissions) is reported with one warn per file for the
 * life of the process, and the caller falls back to the build.
 */
export async function readBrandIcon(
  dir: string | null,
  file: string,
  logger?: Logger,
): Promise<Buffer | null> {
  if (dir === null) return null;
  const full = join(dir, file);
  const skip = (reason: string): null => {
    if (!warned.has(full)) {
      warned.add(full);
      logger?.warn({ file: full }, `brand icon ignored: ${reason}`);
    }
    return null;
  };
  try {
    const info = await stat(full);
    if (!info.isFile()) return skip('not a regular file');
    if (info.size === 0) return skip('empty');
    if (info.size > MAX_BYTES) return skip('over 1 MB');
    const body = await readFile(full);
    if (body.length === 0) return skip('empty');
    return body.length > MAX_BYTES ? skip('over 1 MB') : body;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : skip(`unreadable (${code ?? 'unknown'})`);
  }
}

/**
 * The icons of the installation, from the brand folder, before the files of the web build. Only the paths of the
 * closed list (the file name comes from the list, never from the request); GET and HEAD. Anything readBrandIcon cannot use
 * passes on to the build, which serves its own icon. The file is read at every request, so replacing it needs no
 * restart.
 */
export function brandIcons(opts: BrandIconsOptions): MiddlewareHandler {
  return async (c, next) => {
    if (opts.dir === null || (c.req.method !== 'GET' && c.req.method !== 'HEAD')) return next();
    const icon = BY_PATH.get(c.req.path);
    if (!icon) return next();
    const body = await readBrandIcon(opts.dir, icon.file, opts.logger);
    if (body === null) return next();
    return new Response(c.req.method === 'HEAD' ? null : body, {
      status: 200,
      headers: {
        'Content-Type': icon.type,
        'Content-Length': String(body.length),
        'Cache-Control': 'no-cache, no-transform',
      },
    });
  };
}
