import type { Hono } from 'hono';
import { resolveStaff, type AdminEnv } from '../auth/session.ts';
import { AlliancesReader } from '../read/alliances.ts';
import { MeReader } from '../read/me.ts';
import type { AdminServices } from './services.ts';

/** Who is signed in, the stream of the tab, the alliances. */
export function mountStaffRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const alliances = new AlliancesReader(s.deps.db);
  const me = new MeReader({
    alliances,
    members: s.deps.members,
    modules: s.deps.modules,
    portalUrl: s.deps.portalPublicUrl,
  });

  app.get('/api/admin/me', async (c) => c.json(await me.me(c.var.staff)));

  app.get('/api/admin/alliances', async (c) =>
    c.json({ alliances: await alliances.list(c.var.staff.actor) }),
  );

  // Every minute the stream checks the session again, without sliding it.
  app.get('/api/admin/stream', (c) => {
    const { token } = c.var.staff;
    const alive = async () => (await resolveStaff(s.session, token, false, s.deps.now())) !== null;
    return s.hub.open(c, token, alive);
  });
}
