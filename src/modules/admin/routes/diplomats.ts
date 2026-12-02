import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { invalidHook } from '../../../core/web/errors.ts';
import { membersStrings } from '../../members/strings.ts';
import { diplomatBody, diplomatParam } from '../api/schemas.ts';
import type { AdminEnv } from '../auth/session.ts';
import { DiplomatsReader } from '../read/diplomats.ts';
import { actionResult } from './result.ts';
import type { AdminServices } from './services.ts';

/**
 * The Diplomats of the server, and the role given or taken with the rule of
 * /member diplomat. No alliance scope: ManageService.setDiplomat decides who may (R5 of any alliance, Admins) and on
 * whom (any user of the server but a bot).
 */
export function mountDiplomatsRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  const reader = new DiplomatsReader({ db: deps.db });

  app.get('/api/admin/diplomats', async (c) =>
    c.json(await reader.read(c.var.staff.actor, await deps.alliances.list(), await s.directory.snapshot())),
  );

  app.put(
    '/api/admin/diplomats/:userId',
    zValidator('param', diplomatParam, invalidHook),
    zValidator('json', diplomatBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const { userId } = c.req.valid('param');
      const { on } = c.req.valid('json');
      await deps.manage.setDiplomat(actor, userId, on);
      // As in the Diplomat role change: that user alone is read again, so the lists show the change at once.
      await s.directory.diplomatChanged(userId, on);
      const who = `<@${userId}>`;
      return c.json(
        await actionResult(s, on ? membersStrings.diplomatOn(who) : membersStrings.diplomatOff(who)),
      );
    },
  );
}
