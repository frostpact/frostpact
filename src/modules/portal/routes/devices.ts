import type { Hono } from 'hono';
import { hashToken } from '../../../core/web/sessions.ts';
import type { PortalDevice } from '../api/types.ts';
import { requirePortalPerson, type PortalEnv } from '../auth/session.ts';
import { portalStrings } from '../strings.ts';
import type { PortalServices } from './services.ts';

/** The browsers the person is signed in on, and Sign out other devices. */
export function mountDeviceRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  app.get('/api/portal/me/devices', async (c) => {
    const { who, token } = requirePortalPerson(c);
    const mine = hashToken(token);
    const sessions = await deps.sessions.listSubject('portal', 'portal_member', who.person.id);
    const devices: PortalDevice[] = sessions.map((x) => ({
      device: x.device ?? portalStrings.noDevice,
      createdAt: x.createdAt.toISOString(),
      lastSeenAt: x.lastSeenAt.toISOString(),
      current: x.tokenHash === mine,
    }));
    return c.json({ devices });
  });

  app.delete('/api/portal/me/devices/others', async (c) => {
    const { who, token } = requirePortalPerson(c);
    // The other browsers of the portal, and the panel opened from the portal on every device, this one too: it opens
    // again with one tap. One statement, as every other end of the sessions of a person.
    const signedOut = await deps.sessions.revokePortalMember(who.person.id, token);
    return c.json({ signedOut });
  });
}
