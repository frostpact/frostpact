import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { prefsBody } from '../api/schemas.ts';
import { requirePortalPerson, type PortalEnv } from '../auth/session.ts';
import { offersStaffPush } from '../prefs.ts';
import { portalStrings } from '../strings.ts';
import type { PortalServices } from './services.ts';

/** The language of the portal and the pushes of each type. */
export function mountPrefsRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  app.put('/api/portal/me/prefs', zValidator('json', prefsBody, invalidHook), async (c) => {
    const { who } = requirePortalPerson(c);
    const body = c.req.valid('json');
    const now = deps.now();
    // The staff pushes are only for the staff, turning them off is for everyone.
    if (body.push?.staff === true && !offersStaffPush(who.actor)) {
      throw new ApiError(403, 'forbidden', portalStrings.forbidden);
    }
    if (body.language !== undefined) await deps.prefs.setLanguage(who.person.id, body.language, now);
    if (body.push !== undefined) await deps.prefs.setPush(who.person.id, body.push, now);
    return c.body(null, 204);
  });
}
