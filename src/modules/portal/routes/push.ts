import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { invalidHook } from '../../../core/web/errors.ts';
import { hashToken } from '../../../core/web/sessions.ts';
import { pushEndpointBody, pushSubscriptionBody } from '../api/schemas.ts';
import { requirePortalPerson, type PortalEnv } from '../auth/session.ts';
import type { PortalServices } from './services.ts';

/** The key of the server and the subscriptions of the browsers of the session. */
export function mountPushRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  app.get('/api/portal/push/key', (c) => {
    requirePortalPerson(c);
    return c.json({ key: deps.push.publicKey });
  });
  app.post(
    '/api/portal/push/subscriptions',
    zValidator('json', pushSubscriptionBody, invalidHook),
    async (c) => {
      // The person and the session come from the cookie only, never from the body.
      const { who, token } = requirePortalPerson(c);
      const b = c.req.valid('json');
      await deps.push.subscribe({
        identityId: who.person.id,
        sessionHash: hashToken(token),
        endpoint: b.endpoint,
        p256dh: b.keys.p256dh,
        auth: b.keys.auth,
        language: b.language,
      });
      return c.body(null, 204);
    },
  );
  app.delete(
    '/api/portal/push/subscriptions',
    zValidator('json', pushEndpointBody, invalidHook),
    async (c) => {
      const { who } = requirePortalPerson(c);
      await deps.push.unsubscribe(who.person.id, c.req.valid('json').endpoint);
      return c.body(null, 204);
    },
  );
}
