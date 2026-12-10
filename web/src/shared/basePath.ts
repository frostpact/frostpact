/**
 * The path the server serves this app under, which it writes in the page as <base href>: "/", or "/s/abc/" for a panel
 * behind a proxy that serves it under a path. The build refers to its own files with relative paths; the paths of the
 * server ("/api/…", "/auth/…", "/admin/…") get the base with underBase.
 */
export function currentBase(): string {
  return typeof document === 'undefined' ? '/' : new URL(document.baseURI).pathname;
}

/** A path of the server under the base: "/api/admin/me" → "/s/abc/api/admin/me". */
export function underBase(path: string, base: string = currentBase()): string {
  return `${base}${path.replace(/^\//, '')}`;
}

/** The path of the server of a path of the browser: "/s/abc/admin/members" → "/admin/members". */
export function withoutBase(pathname: string, base: string = currentBase()): string {
  return pathname.startsWith(base) ? `/${pathname.slice(base.length)}` : pathname;
}
