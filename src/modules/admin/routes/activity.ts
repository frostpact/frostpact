import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { ApiError, invalidHook, webStrings } from '../../../core/web/errors.ts';
import { activityQuery } from '../api/schemas.ts';
import type { AdminEnv } from '../auth/session.ts';
import { ActivityReader, decodeCursor } from '../read/activity.ts';
import { staffScope } from '../scope.ts';
import { adminStrings } from '../strings.ts';
import type { AdminServices } from './services.ts';

/** The log of the alliances the staff member sees, a page at a time. */
export function mountActivityRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const reader = new ActivityReader({ db: s.deps.db, identities: s.deps.identities });
  app.get('/api/admin/activity', zValidator('query', activityQuery, invalidHook), async (c) => {
    const { actor } = c.var.staff;
    const query = c.req.valid('query');
    const before = query.before === undefined ? undefined : decodeCursor(query.before);
    if (before === null) {
      throw new ApiError(400, 'invalid', webStrings.invalid, { fields: { before: adminStrings.notACursor } });
    }
    const alliances = await s.deps.alliances.list();
    return c.json(
      await reader.page(
        staffScope(actor, alliances),
        alliances,
        { group: query.group, actor: query.actor, q: query.q, before, limit: query.limit },
        await s.directory.snapshot(),
      ),
    );
  });
}
