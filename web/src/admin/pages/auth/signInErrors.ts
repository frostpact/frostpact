import type { SignInError } from '@api/admin';
import { brand } from '@shared/lib/brand';
import { underBase } from '@shared/basePath';
import { pageMeta, withReturnTo } from '@shared/platform';

/** The texts of Sign in for the codes of /admin/login?error=; {brand}: the name of the installation. */
export const SIGN_IN_ERRORS: Record<SignInError, string> = {
  denied: 'Sign-in was cancelled on Discord.',
  expired: 'The sign-in took too long or started in another tab. Try again.',
  not_staff: 'Only R4, R5 and Admins can use the panel.',
  not_in_server: 'Your Discord account is not in the {brand} server.',
  discord_unavailable: 'Discord did not answer. Try again in a minute.',
  signed_out: 'Your session has ended. Sign in again.',
  portal_expired:
    'This link from the portal has expired or was already used. Open the staff panel again from the portal.',
  portal_closed: "The portal isn't open yet.",
  unavailable: 'The panel could not open right now. Try again in a minute.',
};

/** Under the Discord button: the way in for staff without Discord. */
export const NO_DISCORD_HINT = 'No Discord? Open the staff panel from the portal: More → Staff panel.';

export function signInError(code: string | null): string | null {
  if (code === null || !Object.hasOwn(SIGN_IN_ERRORS, code)) return null;
  return SIGN_IN_ERRORS[code as SignInError].replace('{brand}', () => brand());
}

/** Where the button sends the browser: the bot starts the Discord sign-in (or the platform, when the page carries its address) and comes back to `returnTo`. */
export function discordLoginHref(
  returnTo: string | null,
  platformSignIn: string | null = pageMeta('sign-in'),
): string {
  const target =
    returnTo !== null && returnTo.startsWith('/admin') && !returnTo.startsWith('/admin/login')
      ? returnTo
      : '/admin/overview';
  if (platformSignIn !== null) return withReturnTo(platformSignIn, target);
  return underBase(`/auth/discord/login?returnTo=${encodeURIComponent(target)}`);
}
