import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { invalidHook } from '../../../core/web/errors.ts';
import { deleteMeBody } from '../api/schemas.ts';
import { clearPortalCookie, requirePortalPerson, type PortalEnv } from '../auth/session.ts';
import { erasePortalData } from '../erase.ts';
import type { PortalServices } from './services.ts';

/** Delete my data. */
export function mountDeleteMeRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  app.delete('/api/portal/me', zValidator('json', deleteMeBody, invalidHook), async (c) => {
    const { who } = requirePortalPerson(c);
    const id = who.person.id;
    const now = deps.now();
    // A person with Discord can register again, so only a person without it is closed for good. Closed
    // first: a notification that comes while the data goes is not written (PortalNotifications.add).
    const closes = !who.person.discordUserId;
    if (closes) await deps.identities.markErased(id, now);
    try {
      // "Delete my data": the members' unregister runs the erasers of every module, the portal's too.
      const member = await deps.members.get(id);
      if (member) await deps.accounts.unregister(id, now);
      else await erasePortalData(deps, id);
    } catch (err) {
      // Refused (a rejection of less than 24 hours) or not finished: the person can sign in and try again.
      if (closes) await deps.identities.unmarkErased(id);
      throw err;
    }
    clearPortalCookie(c);
    return c.body(null, 204);
  });
}
