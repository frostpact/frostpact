import type { PortalSignInError } from '@api/portal';
import type { MessageKey } from '../i18n';
import { pageMeta, withReturnTo } from '@shared/platform';
import { safeReturnTo } from './session';

/** The address that starts the sign-in with Discord (or with the hosting platform, when the page carries its address): it comes back to a page of the portal, never anywhere else. */
export function discordLoginUrl(
  returnTo: string | null,
  platformSignIn: string | null = pageMeta('sign-in'),
): string {
  if (platformSignIn !== null) return withReturnTo(platformSignIn, safeReturnTo(returnTo));
  return `/auth/discord/login?returnTo=${encodeURIComponent(safeReturnTo(returnTo))}`;
}

const ERROR_TEXTS: Record<PortalSignInError, MessageKey> = {
  denied: 'error.denied',
  expired: 'error.expired',
  discord_unavailable: 'error.discordUnavailable',
  not_in_server: 'error.notInServer',
  portal_closed: 'error.portalClosed',
  link_expired: 'error.linkExpired',
  signed_out: 'error.signedOut',
};

/** The text key of the `?error=` of Sign in; an unknown value shows nothing (the query is not ours to trust). */
export function signInErrorKey(value: string | null): MessageKey | null {
  return value !== null && Object.hasOwn(ERROR_TEXTS, value) ? ERROR_TEXTS[value as PortalSignInError] : null;
}

/** The code of a personal link in the fragment of the page (43 characters of base64url), or null. */
export function parseLinkCode(hash: string): string | null {
  const code = hash.startsWith('#') ? hash.slice(1) : hash;
  return /^[A-Za-z0-9_-]{43}$/.test(code) ? code : null;
}

let taken: { code: string | null } | undefined;

/**
 * The code of the link, taken once: it is read from the fragment and the fragment is removed from the address at
 * once. The result stays in memory, so a second render (Strict Mode) finds the code that is no longer in the address.
 */
export function takeLinkCode(win: {
  location: { hash: string; pathname: string; search: string };
  history: History;
}): string | null {
  if (taken) return taken.code;
  taken = { code: parseLinkCode(win.location.hash) };
  if (win.location.hash !== '') {
    win.history.replaceState(win.history.state, '', `${win.location.pathname}${win.location.search}`);
  }
  return taken.code;
}

/** Tests only: forget the code taken. */
export function resetLinkCode(): void {
  taken = undefined;
}
