import type { QueryClient } from '@tanstack/react-query';
import { underBase, withoutBase } from '@shared/basePath';

/** Set once /me answered in this browser: a later 401 means a session ended, not a first visit. */
const HAD_SESSION_KEY = 'admin-had-session';
// The same for this tab when the storage is blocked.
let seenInTab = false;

/** /me answered: this browser has a session. */
export function rememberSession(): void {
  seenInTab = true;
  try {
    localStorage.setItem(HAD_SESSION_KEY, '1');
  } catch {
    // Storage blocked: the tab remembers it.
  }
}

/** Sign out: the next 401 is not a session that ended on its own. */
export function forgetSession(): void {
  seenInTab = false;
  try {
    localStorage.removeItem(HAD_SESSION_KEY);
  } catch {
    // Storage blocked: nothing was written.
  }
}

/** Whether this browser had a session: only then Sign in says "Your session has ended" (a first visit says nothing). */
export function hadSession(): boolean {
  if (seenInTab) return true;
  try {
    return localStorage.getItem(HAD_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

/** The query of Sign in for a page without a session: `?returnTo=…`, with `error=signed_out` when one `ended`. */
export function signInSearch(returnTo: string, ended: boolean): string {
  const back = `returnTo=${encodeURIComponent(returnTo)}`;
  return ended ? `?error=signed_out&${back}` : `?${back}`;
}

/** The address of Sign in for a page without a session, coming back to it afterwards. */
export function signInUrl(location: { pathname: string; search: string }, ended: boolean): string {
  return underBase(
    `/admin/login${signInSearch(`${withoutBase(location.pathname)}${location.search}`, ended)}`,
  );
}

/** The windows already on their way to Sign in: the page reloads there, so the set lives as long as the window. */
const leaving = new WeakSet<object>();

/**
 * Goes to an address of Sign in once per page: the first one wins. After Sign out, the empty cache reads /me again
 * and gets a 401 before the browser left; that 401 must not send it to `?returnTo=` of the page it was leaving.
 */
export function leaveTo(url: string): void {
  if (leaving.has(window)) return;
  leaving.add(window);
  window.location.assign(url);
}

/** A 401 or a `signed_out` of the stream: the cache goes and the browser opens Sign in (never from Sign in itself). */
export function goToSignIn(client: QueryClient): void {
  if (withoutBase(window.location.pathname).startsWith('/admin/login') || leaving.has(window)) return;
  client.clear();
  leaveTo(signInUrl(window.location, hadSession()));
}
