import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { LINK_CODE_SHAPE } from '../../../core/web/loginLinks.ts';
import { clientIp, rateLimit, RateLimiter } from '../../../core/web/security.ts';
import { portalLinkBody } from '../api/schemas.ts';
import { openPortalSession, portalToken, type PortalEnv } from '../auth/session.ts';
import { portalStrings } from '../strings.ts';
import type { PortalServices } from './services.ts';

/**
 * The personal link. The GET only passes the code to the page in the fragment (no
 * log, no Referer): the apps that open a link for its preview would use it up. The POST of the page signs in.
 */
export function mountLinkRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  // One counter for both routes: 20 a minute per IP.
  const limiter = new RateLimiter(deps.linksPerMinute ?? 20, 60_000);
  app.use('/auth/link/*', rateLimit(limiter, clientIp));
  app.use('/api/portal/link', rateLimit(limiter, clientIp));

  app.get('/auth/link/:code', (c) => {
    const code = c.req.param('code');
    return c.redirect(
      LINK_CODE_SHAPE.test(code) ? `/portal/link#${code}` : '/portal/signin?error=link_expired',
      302,
    );
  });

  app.post('/api/portal/link', zValidator('json', portalLinkBody, invalidHook), async (c) => {
    // Before the link is used: it still works when the portal opens.
    if (!deps.open) throw new ApiError(403, 'portal_closed', portalStrings.closed);
    const expired = () => new ApiError(410, 'link_expired', portalStrings.linkExpired);
    const now = deps.now();
    const identityId = await deps.links.consume(c.req.valid('json').code, now);
    if (identityId === null) throw expired();
    if (!(await s.auth.resolve(identityId)).ok) throw expired();
    // A browser that was signed in as someone else is not any more.
    const previous = portalToken(c);
    if (previous !== null) await deps.sessions.revoke(previous);
    await openPortalSession(deps.sessions, c, identityId, now);
    deps.logger.info({ identityId }, 'portal sign-in with a link');
    return c.json({ ok: true });
  });
}
