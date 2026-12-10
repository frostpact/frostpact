import { zValidator } from '@hono/zod-validator';
import type { Hono, MiddlewareHandler } from 'hono';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { aiSettingsBody, aiUsageQuery } from '../api/schemas.ts';
import type { AdminEnv } from '../auth/session.ts';
import { AiSettingsReader } from '../read/aiSettings.ts';
import { AiUsageReader, aiCallsCsv, usageFilter } from '../read/aiUsage.ts';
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
    credits: deps.credits,
  });

  const usage = new AiUsageReader({ db: deps.db, settings: deps.aiSettings, identities: deps.identities });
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

  app.get('/api/admin/ai/usage', guard, zValidator('query', aiUsageQuery, invalidHook), async (c) => {
    const now = deps.now();
    return c.json(await usage.report(usageFilter(c.req.valid('query'), now), now, await directory()));
  });

  // Every call of the period, with the id of the person only; each download leaves a log row without #bot-log.
  app.get('/api/admin/ai/usage.csv', guard, zValidator('query', aiUsageQuery, invalidHook), async (c) => {
    const f = usageFilter(c.req.valid('query'), deps.now());
    const rows = await usage.calls(f);
    await deps.audit.record(
      {
        actorId: c.var.staff.actor.identityId,
        action: 'export.ai_usage',
        target: 'ai-usage.csv',
        details: { rows: rows.length, from: f.fromDay, to: f.toDay, feature: f.feature ?? 'all' },
      },
      { notify: false },
    );
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="ai-usage-${f.fromDay}-${f.toDay}.csv"`);
    // The UTF-8 BOM first, as the other exports: without it Excel reads the file in the local code page.
    return c.body(`\uFEFF${aiCallsCsv(rows)}`);
  });
}
