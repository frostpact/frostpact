import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { invalidHook } from '../../../core/web/errors.ts';
import { overviewQuery } from '../api/schemas.ts';
import type { AdminEnv } from '../auth/session.ts';
import { OverviewReader } from '../read/overview.ts';
import { viewScope } from '../scope.ts';
import type { AdminServices } from './services.ts';

/** The overview of the alliances in scope, `?alliance=` to look at one. */
export function mountOverviewRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  const overview = new OverviewReader({
    db: deps.db,
    identities: deps.identities,
    gateway: deps.gateway,
    modules: deps.modules,
  });
  app.get('/api/admin/overview', zValidator('query', overviewQuery, invalidHook), async (c) => {
    const { actor } = c.var.staff;
    const { alliance } = c.req.valid('query');
    const requested = alliance === undefined ? undefined : Number(alliance);
    const alliances = await deps.alliances.list();
    const scope = viewScope(actor, alliances, requested);
    return c.json(await overview.read(actor, scope, alliances, await s.directory.snapshot(), deps.now()));
  });
}
