import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { canUsePanel } from '../../../core/permissions.ts';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { staffHandoffBody } from '../api/schemas.ts';
import type { StaffHandoff } from '../api/types.ts';
import { requirePortalPerson, type PortalEnv } from '../auth/session.ts';
import { portalStrings } from '../strings.ts';
import type { PortalServices } from './services.ts';

const TARGETS = { home: '/admin/overview', requests: '/admin/requests' } as const;

/**
 * The hand-off to the staff panel. A code of 60 seconds in login_links (`staff`) and the address
 * of the panel that uses it; the panel opens a session on the identity (`portal_member`). Only for who may use the
 * panel (canUsePanel); with the portal closed only an Admin gets here (PortalAuth).
 */
export function mountStaffPanelRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  app.post('/api/portal/staff/handoff', zValidator('json', staffHandoffBody, invalidHook), async (c) => {
    const { who } = requirePortalPerson(c);
    if (!canUsePanel(who.actor)) throw new ApiError(403, 'forbidden', portalStrings.forbidden);
    const target = TARGETS[c.req.valid('json').to ?? 'home'];
    // In platform mode the panel takes the platform's identity of the person: no code to hand over, and no way in for
    // someone without Discord (the platform signs people in with Discord).
    if (deps.platform !== null) {
      if (who.person.discordUserId === null)
        throw new ApiError(403, 'forbidden', portalStrings.panelNeedsDiscord);
      const result: StaffHandoff = {
        url: `${deps.adminUrl}${target}`,
        expiresAt: new Date(deps.now().getTime() + 60_000).toISOString(),
      };
      return c.json(result);
    }
    const { code, expiresAt } = await deps.links.createHandoff(who.person.id, deps.now());
    const result: StaffHandoff = {
      url: `${deps.adminUrl}/auth/portal/${code}?returnTo=${encodeURIComponent(target)}`,
      expiresAt: expiresAt.toISOString(),
    };
    return c.json(result);
  });
}
