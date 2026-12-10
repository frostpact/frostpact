import type { MiddlewareHandler } from 'hono';
import { getPath } from 'hono/utils/url';

/**
 * The path a web app is served under, from its public address: '' for an origin (https://admin.example.org), '/panel'
 * for https://example.org/panel. The proxy in front keeps that path in the requests; the app answers only under it.
 */
export function basePathOf(publicUrl: string): string {
  const path = new URL(publicUrl).pathname;
  return path === '/' ? '' : path;
}

/** The path that a request outside the base path becomes: no route matches it, and no file (it starts with a dot). */
const OUTSIDE = '/.outside';

/**
 * The getPath of a Hono app served under `base`: the routes and the files see the path without it, and a request
 * outside it matches nothing, so it gets the 404 of the app.
 */
export function pathUnder(base: string): (request: Request) => string {
  return (request) => {
    const path = getPath(request);
    if (base === '') return path;
    if (path === base) return '/';
    return path.startsWith(`${base}/`) ? path.slice(base.length) : OUTSIDE;
  };
}

/** Puts the base path back in front of a redirect to a path of the app (`/admin/…` → `/panel/admin/…`). */
export function locationUnder(base: string): MiddlewareHandler {
  return async (c, next) => {
    await next();
    if (base === '') return;
    const location = c.res.headers.get('Location');
    if (location?.startsWith('/') && !location.startsWith('//'))
      c.res.headers.set('Location', `${base}${location}`);
  };
}
