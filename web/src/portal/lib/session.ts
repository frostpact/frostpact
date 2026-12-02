import { createContext, useContext } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { PortalMe } from '@api/portal';

/** The person of the portal, for the pages under RequirePortal. */
export const PortalMeContext = createContext<PortalMe | null>(null);

export function usePortal(): PortalMe {
  const me = useContext(PortalMeContext);
  if (!me) throw new Error('usePortal outside of RequirePortal');
  return me;
}

/** Set once /me answered in this browser: a later 401 means a session ended, not a first visit. */
const HAD_SESSION_KEY = 'portal-had-session';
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

/** The query of Sign in for a page without a session: `?returnTo=…`, with `error=signed_out` when one ended. */
export function signInSearch(returnTo: string, ended: boolean): string {
  const back = `returnTo=${encodeURIComponent(returnTo)}`;
  return ended ? `?error=signed_out&${back}` : `?${back}`;
}

/** The address of Sign in for a page without a session, coming back to it afterwards. */
export function signInUrl(location: { pathname: string; search: string }, ended: boolean): string {
  return `/portal/signin${signInSearch(`${location.pathname}${location.search}`, ended)}`;
}

/**
 * The `returnTo` of Sign in, validated: only a path of the portal (`/portal`, `/portal/…`), never a page of Sign in
 * itself, never `//` or a backslash (an address of another site) or a `..` segment. Anything else is the start page.
 */
export function safeReturnTo(value: string | null): string {
  const fallback = '/portal/';
  if (value === null || !/^\/portal(?:[/?#]|$)/.test(value)) return fallback;
  if (value.includes('//') || value.includes('\\') || [...value].some((c) => c.charCodeAt(0) < 32))
    return fallback;
  if (/^\/portal\/(?:signin|link|register)(?:[/?#]|$)/.test(value)) return fallback;
  // A `..` segment (also written %2e%2e) would leave /portal once the browser resolves the path.
  const path = value.split(/[?#]/)[0]!;
  if (path.split('/').some((segment) => /^(?:\.|%2e){2}$/i.test(segment))) return fallback;
  return value;
}

/** The pages that work without a session: a 401 there does not send the browser anywhere. */
const PUBLIC_PATHS = ['/portal/signin', '/portal/link', '/portal/register'];

/** The windows already on their way to Sign in: the page reloads there, so the set lives as long as the window. */
const leaving = new WeakSet<object>();

/**
 * Goes to an address once per page: the first one wins. After Sign out, the empty cache reads /me again and gets a
 * 401 before the browser left; that 401 must not turn Sign out into "Your session has ended".
 */
export function leaveTo(url: string): void {
  if (leaving.has(window)) return;
  leaving.add(window);
  window.location.assign(url);
}

/** A 401: the cache goes and the browser opens Sign in (never from a public page), saying so only if a session ended. */
export function goToSignIn(client: QueryClient): void {
  const path = window.location.pathname;
  if (leaving.has(window) || PUBLIC_PATHS.some((p) => path === p || path.startsWith(`${p}/`))) return;
  client.clear();
  leaveTo(signInUrl(window.location, hadSession()));
}
