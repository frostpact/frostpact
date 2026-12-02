import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { invalidHook } from '../../../core/web/errors.ts';
import { notificationsReadBody } from '../api/schemas.ts';
import { requirePortalPerson, type PortalEnv } from '../auth/session.ts';
import type { PortalServices } from './services.ts';

/** The bell. Only the methods filtered by identity: never `get(id)`. */
export function mountNotificationRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  app.get('/api/portal/notifications', async (c) => {
    const { who } = requirePortalPerson(c);
    return c.json(await s.notifications.list(who.person.id));
  });
  app.put(
    '/api/portal/notifications/read',
    zValidator('json', notificationsReadBody, invalidHook),
    async (c) => {
      const { who } = requirePortalPerson(c);
      const unread = await s.notifications.markRead(who.person.id, Number(c.req.valid('json').upTo));
      return c.json({ unread });
    },
  );
}
