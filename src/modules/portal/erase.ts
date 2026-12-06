import { eq } from 'drizzle-orm';
import { forgetAiCalls } from '../../core/ai/ledger.ts';
import {
  calendarTokens,
  identityLinkRequests,
  portalNotifications,
  portalPrefs,
  pushSubscriptions,
  writingDrafts,
} from '../../core/db/schema.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { PortalDeps } from './deps.ts';

/**
 * What the portal keeps about a person, deleted by /unregister and by Delete my data: the sessions (also the ones of
 * the panel opened from the portal), the push subscriptions, the calendar token, the notifications, the personal
 * links, the preferences, the request to link a Discord account and the drafts of the writing help. It also takes the
 * person out of the log of the AI calls (the rows stay, for the costs).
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
  await deps.db.delete(writingDrafts).where(eq(writingDrafts.identityId, identityId));
  await forgetAiCalls(deps.db, identityId);
}
