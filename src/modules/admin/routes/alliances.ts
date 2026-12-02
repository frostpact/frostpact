import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import type { Actor } from '../../../core/permissions.ts';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { parseAllianceInput } from '../../structure/allianceService.ts';
import { formatApplyResult } from '../../structure/formatPlan.ts';
import { structureStrings } from '../../structure/strings.ts';
import { allianceBody, allianceParam, emptyBody } from '../api/schemas.ts';
import type { Alliance, AllianceResult } from '../api/types.ts';
import type { AdminEnv } from '../auth/session.ts';
import { AlliancesReader } from '../read/alliances.ts';
import { adminStrings } from '../strings.ts';
import { actionResult } from './result.ts';
import type { AdminServices } from './services.ts';

/**
 * An alliance added or archived through AllianceService, the service of /alliance:
 * Admins only, the roles, the channels and the setup run of /setup apply on the real server.
 */
export function mountAlliancesRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  const reader = new AlliancesReader(deps.db);
  const apiAlliance = async (actor: Actor, id: number): Promise<Alliance> => {
    const found = (await reader.list(actor)).find((a) => a.id === String(id));
    if (!found) throw new ApiError(404, 'not_found', adminStrings.allianceNotFound);
    return found;
  };

  app.post('/api/admin/alliances', zValidator('json', allianceBody, invalidHook), async (c) => {
    const { actor } = c.var.staff;
    const { alliance, report } = await deps.allianceService.add(
      actor,
      parseAllianceInput(c.req.valid('json')),
    );
    const message = structureStrings.allianceAdded(alliance.tag, formatApplyResult(null, report));
    const answer: AllianceResult = {
      ...(await actionResult(s, message)),
      alliance: await apiAlliance(actor, alliance.id),
    };
    return c.json(answer);
  });

  app.post(
    '/api/admin/alliances/:id/archive',
    zValidator('param', allianceParam, invalidHook),
    zValidator('json', emptyBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const found = await deps.alliances.findById(Number(c.req.valid('param').id));
      if (!found) throw new ApiError(404, 'not_found', adminStrings.allianceNotFound);
      const archived = await deps.allianceService.archive(actor, found.tag);
      const answer: AllianceResult = {
        ...(await actionResult(s, structureStrings.allianceArchived(archived.tag))),
        alliance: await apiAlliance(actor, archived.id),
      };
      return c.json(answer);
    },
  );
}
