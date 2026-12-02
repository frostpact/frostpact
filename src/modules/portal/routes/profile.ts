import type { Hono } from 'hono';
import { requirePortalPerson, type PortalEnv } from '../auth/session.ts';
import { readProfile } from '../read/profile.ts';
import type { PortalServices } from './services.ts';

/** The accounts and the attendance of the person. */
export function mountProfileRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  app.get('/api/portal/profile', async (c) => {
    const { who } = requirePortalPerson(c);
    const accounts = await deps.members.accounts(who.person.id);
    return c.json(
      await readProfile(deps.db, {
        accounts,
        member: who.member,
        eventsOn: deps.events !== null,
        maxFarmAccounts: deps.maxFarmAccounts,
        now: deps.now(),
      }),
    );
  });
}
