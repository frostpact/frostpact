import type { Hono } from 'hono';
import type { AdminEnv } from '../auth/session.ts';
import { SettingsReader } from '../read/settings.ts';
import type { AdminServices } from './services.ts';

/** The limits of the bot, the catalog of the events and who can do what. */
export function mountSettingsRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const reader = new SettingsReader({
    limits: s.deps.limits,
    presets: () => s.deps.events?.presets ?? [],
  });
  app.get('/api/admin/settings', (c) => c.json(reader.info()));
}
