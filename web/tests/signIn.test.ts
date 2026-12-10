import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_BRAND, setBrand } from '@shared/lib/brand';
import {
  discordLoginHref,
  NO_DISCORD_HINT,
  SIGN_IN_ERRORS,
  signInError,
} from '@admin/pages/auth/signInErrors';

describe('Sign in', () => {
  afterEach(() => setBrand(DEFAULT_BRAND));

  it('has a text for every error code', () => {
    expect(SIGN_IN_ERRORS).toEqual({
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
    });
    expect(signInError('portal_expired')).toBe(
      'This link from the portal has expired or was already used. Open the staff panel again from the portal.',
    );
    expect(signInError('portal_closed')).toBe("The portal isn't open yet.");
    expect(signInError('not_staff')).toBe('Only R4, R5 and Admins can use the panel.');
    expect(signInError('unavailable')).toBe('The panel could not open right now. Try again in a minute.');
    setBrand('Icefall');
    expect(signInError('not_in_server')).toBe('Your Discord account is not in the Icefall server.');
    expect(signInError('toString')).toBeNull();
    expect(signInError(null)).toBeNull();
  });

  it('points staff without Discord to the portal', () => {
    expect(NO_DISCORD_HINT).toBe('No Discord? Open the staff panel from the portal: More → Staff panel.');
  });

  it('sends the button to the Discord sign-in of the bot with the page to come back to', () => {
    expect(discordLoginHref('/admin/settings?tab=x')).toBe(
      '/auth/discord/login?returnTo=%2Fadmin%2Fsettings%3Ftab%3Dx',
    );
    expect(discordLoginHref(null)).toBe('/auth/discord/login?returnTo=%2Fadmin%2Foverview');
    expect(discordLoginHref('https://evil.example')).toBe('/auth/discord/login?returnTo=%2Fadmin%2Foverview');
    expect(discordLoginHref('/admin/login?error=denied')).toBe(
      '/auth/discord/login?returnTo=%2Fadmin%2Foverview',
    );
  });

  it('sends the button to the platform when the page carries its address', () => {
    const signIn = 'https://example.org/auth/sign-in?to=https%3A%2F%2Fexample.org%2Fs%2Fa';
    expect(discordLoginHref('/admin/settings', signIn)).toBe(`${signIn}&returnTo=%2Fadmin%2Fsettings`);
    expect(discordLoginHref(null, signIn)).toBe(`${signIn}&returnTo=%2Fadmin%2Foverview`);
    expect(discordLoginHref('/admin/login?error=denied', signIn)).toBe(
      `${signIn}&returnTo=%2Fadmin%2Foverview`,
    );
  });
});
