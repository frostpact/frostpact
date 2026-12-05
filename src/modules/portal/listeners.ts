import type { PortalDeps } from './deps.ts';
import { FollowPushes } from './push/follows.ts';
import { MentionPushes } from './push/mentions.ts';
import { PortalNoticeHandler } from './push/notices.ts';
import type { PortalServices } from './routes/services.ts';

/**
 * What the portal listens to: the notices of the modules and the messages of the chat that push. Apart
 * from createPortalApp, which some tests build more than once on the same parts. Returns what stops them: the onStop
 * of the module calls it first, then waits for the pushes still going out.
 */
export function startPortalListeners(deps: PortalDeps, s: PortalServices): () => void {
  const handler = new PortalNoticeHandler({
    db: deps.db,
    push: deps.push,
    notifications: s.notifications,
    auth: s.auth,
    identities: deps.identities,
    chat: s.chat,
    gateway: deps.gateway,
    tickets: deps.tickets,
    logger: deps.logger,
  });
  const stops: (() => void)[] = [deps.notices.on('portal', (n) => handler.handle(n))];
  // The mention pushes of the chat: only with the chat and with the pushes on (no VAPID keys: nothing listens).
  if (s.chat !== null && deps.push.enabled) {
    stops.push(
      new MentionPushes({
        live: deps.live,
        chat: s.chat,
        push: deps.push,
        watching: s.watching,
        identities: deps.identities,
        members: deps.members,
        allianceRoles: deps.allianceRoles,
        gateway: deps.gateway,
        now: deps.now,
      }).start(),
    );
    // The pushes of who follows a post or a forum.
    stops.push(
      new FollowPushes({
        live: deps.live,
        chat: s.chat,
        push: deps.push,
        watching: s.watching,
        identities: deps.identities,
        members: deps.members,
        allianceRoles: deps.allianceRoles,
        gateway: deps.gateway,
        now: deps.now,
      }).start(),
    );
  }
  return () => {
    for (const stop of stops.splice(0)) stop();
  };
}
