import { zValidator } from '@hono/zod-validator';
import type { Hono, MiddlewareHandler } from 'hono';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { aiSettingsBody } from '../api/schemas.ts';
import type { AdminEnv } from '../auth/session.ts';
import { AiSettingsReader } from '../read/aiSettings.ts';
import { adminStrings } from '../strings.ts';
import type { AdminServices } from './services.ts';

/** Settings → AI and AI usage: for the Admins, while an AI feature is on. */
export function mountAiRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  const settings = new AiSettingsReader({
    db: deps.db,
    settings: deps.aiSettings,
    identities: deps.identities,
    now: deps.now,
  });
  const guard: MiddlewareHandler<AdminEnv> = async (c, next) => {
    if (!deps.modules.ai) throw new ApiError(404, 'not_found', adminStrings.moduleOff);
    if (!c.var.staff.actor.isAdmin) throw new ApiError(403, 'forbidden', adminStrings.adminOnly);
    await next();
  };
  /** The names of the last read of the server; Discord is read only when there is none yet. */
  const directory = async () => s.directory.peek() ?? (await s.directory.snapshot());

  app.get('/api/admin/ai/settings', guard, async (c) => c.json(await settings.info(await directory())));

  app.put('/api/admin/ai/settings', guard, zValidator('json', aiSettingsBody, invalidHook), async (c) => {
    const { feature, ...change } = c.req.valid('json');
    if (!deps.aiSettings.features().includes(feature)) {
      throw new ApiError(404, 'not_found', adminStrings.aiFeatureOff);
    }
    await deps.aiSettings.update(c.var.staff.actor, feature, change);
    return c.json(await settings.info(await directory()));
  });
}
