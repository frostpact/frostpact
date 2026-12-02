import type { Hono } from 'hono';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { readDonations } from '../read/donations.ts';
import type { PortalServices } from './services.ts';

/** The page Donations, for an approved member. */
export function mountDonationRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  app.get('/api/portal/donations', async (c) => {
    requireApproved(c);
    return c.json(await readDonations(s.deps.db, s.deps.now()));
  });
}
