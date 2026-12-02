/**
 * Sign out asks first of a person without Discord: they come back only with a new personal link from the staff.
 * With Discord, Sign in is one tap away and nothing is asked.
 */
export function signOutNeedsConfirm(me: { hasDiscord: boolean }): boolean {
  return !me.hasDiscord;
}
