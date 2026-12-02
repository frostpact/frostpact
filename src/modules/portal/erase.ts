import { eq } from 'drizzle-orm';
import {
  calendarTokens,
  identityLinkRequests,
  portalNotifications,
  portalPrefs,
  pushSubscriptions,
} from '../../core/db/schema.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { PortalDeps } from './deps.ts';

/**
 * What the portal keeps about a person, deleted by /unregister and by Delete my data: the
 * sessions (also the ones of the panel opened from the portal), the push subscriptions, the calendar token, the
 * notifications, the personal links, the preferences and the request to link a Discord account.
 */
export async function erasePortalData(
  deps: Pick<PortalDeps, 'db' | 'sessions' | 'links'>,
  identityId: IdentityId,
): Promise<void> {
  await deps.sessions.revokePortalMember(identityId);
  await deps.db.delete(pushSubscriptions).where(eq(pushSubscriptions.identityId, identityId));
  await deps.db.delete(calendarTokens).where(eq(calendarTokens.identityId, identityId));
  await deps.db.delete(portalNotifications).where(eq(portalNotifications.identityId, identityId));
  await deps.links.revokeIdentity(identityId);
  await deps.db.delete(portalPrefs).where(eq(portalPrefs.identityId, identityId));
  await deps.db.delete(identityLinkRequests).where(eq(identityLinkRequests.identityId, identityId));
}
