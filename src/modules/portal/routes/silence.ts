import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { invalidHook } from '../../../core/web/errors.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import { personParam, silenceBody } from '../api/schemas.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import type { PortalServices } from './services.ts';

/** Silence in the portal who has no Discord, or lift it; the staff who can act on the member. */
export function mountSilenceRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  app.put(
    '/api/portal/people/:id/silence',
    zValidator('param', personParam, invalidHook),
    zValidator('json', silenceBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      const { minutes, reason } = c.req.valid('json');
      const { until } = await deps.silences.set(
        who.actor,
        c.req.valid('param').id as IdentityId,
        minutes,
        reason,
        deps.now(),
      );
      return c.json({ until: until === null ? null : until.toISOString() });
    },
  );
}
