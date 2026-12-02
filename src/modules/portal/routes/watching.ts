import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { invalidHook } from '../../../core/web/errors.ts';
import { rateLimit, RateLimiter } from '../../../core/web/security.ts';
import { watchingBody } from '../api/schemas.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import type { PortalServices } from './services.ts';

export const WATCHING_PATH = '/api/portal/watching';
/** The tab says it at every change of channel or visibility and every minute: a limit of its own. */
export const WATCHING_PER_MINUTE = 120;

/** The channel this tab shows; the stream has the stream, this route says where the person is looking. */
export function mountWatchingRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const perSession = new RateLimiter(WATCHING_PER_MINUTE, 60_000, () => s.deps.now().getTime());
  app.put(
    WATCHING_PATH,
    rateLimit(perSession, (c) => c.var.portal?.token ?? null),
    zValidator('json', watchingBody, invalidHook),
    (c) => {
      const { who, token } = requireApproved(c);
      s.watching.set(token, who.person.id, c.req.valid('json').channelId, s.deps.now().getTime());
      return c.body(null, 204);
    },
  );
}
