import { zValidator } from '@hono/zod-validator';
import type { Context, Hono } from 'hono';
import { newErrorRef } from '../../../core/errors.ts';
import { invalidHook } from '../../../core/web/errors.ts';
import { PORTAL_OAUTH_COOKIE } from '../../../core/web/cookies.ts';
import { clientIp, csrfGuard, jsonBodyOnly, rateLimit, RateLimiter } from '../../../core/web/security.ts';
import type { WebSubject } from '../../../core/web/sessions.ts';
import type { SignInError } from '../../admin/api/types.ts';
import type { DiscordLoginArea } from '../../admin/auth/discordLogin.ts';
import { portalLogoutBody } from '../api/schemas.ts';
import type { PortalSignInError } from '../api/types.ts';
import { safePortalReturnTo } from '../auth/returnTo.ts';
import { clearPortalCookie, openPortalSession, portalToken, type PortalEnv } from '../auth/session.ts';
import type { PortalServices } from './services.ts';

const signInErrorUrl = (code: PortalSignInError | SignInError) => `/portal/signin?error=${code}`;

/** What differs from the panel's Discord sign-in: the cookie and key of the state, the targets, the error page. */
export const PORTAL_DISCORD_AREA: DiscordLoginArea = {
  stateCookie: PORTAL_OAUTH_COOKIE,
  keyInfo: 'portal oauth-state',
  safeReturnTo: safePortalReturnTo,
  errorUrl: (code) => signInErrorUrl(code),
};

/**
 * Every login method under /auth/{id}/ with 20 requests a minute per IP, the session once the method knows who
 * signed in, and Sign out.
 */
export function mountPortalAuthRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  const signIns = new RateLimiter(deps.signInsPerMinute ?? 20, 60_000);

  // Always a redirect: a failure of the gateway or the database goes to the sign-in page with a ref in the log. The
  // session of a person with Discord belongs to their identity, not to the snowflake.
  const onSubject = async (c: Context, subject: WebSubject, returnTo: string): Promise<Response> => {
    const target = safePortalReturnTo(returnTo);
    const now = deps.now();
    let identityId: string;
    try {
      if (subject.kind !== 'discord') {
        deps.logger.info({ kind: subject.kind }, 'portal sign-in refused');
        return c.redirect(signInErrorUrl('expired'), 302);
      }
      // A stranger to the server never gets an identity row from a sign-in.
      const known = await deps.identities.byDiscord(subject.id);
      if (known === null && !(await deps.gateway().getMember(subject.id))) {
        deps.logger.info({ reason: 'not_in_server' }, 'portal sign-in refused');
        return c.redirect(signInErrorUrl('not_in_server'), 302);
      }
      const id = known ?? (await deps.identities.forDiscord(subject.id));
      const check = await s.auth.resolve(id);
      if (!check.ok) {
        deps.logger.info({ reason: check.reason }, 'portal sign-in refused');
        const code =
          check.reason === 'not_in_server' || check.reason === 'portal_closed' ? check.reason : 'expired';
        return c.redirect(signInErrorUrl(code), 302);
      }
      identityId = id;
      // A browser that was signed in as someone else is not any more: their session ends, and its push subscription
      // with it (as the personal link does).
      const previous = portalToken(c);
      if (previous !== null) await deps.sessions.revoke(previous);
      await openPortalSession(deps.sessions, c, id, now);
    } catch (err) {
      deps.logger.error({ err, ref: newErrorRef() }, 'portal sign-in failed');
      return c.redirect(signInErrorUrl('discord_unavailable'), 302);
    }
    deps.logger.info({ identityId }, 'portal sign-in');
    return c.redirect(target, 302);
  };
  for (const method of deps.loginMethods) {
    app.use(`/auth/${method.id}/*`, rateLimit(signIns, clientIp));
    method.mount(app, onSubject);
  }

  // The CSRF guard of the changes; 204 also when there is no session or it was already over.
  app.use('/api/portal/logout', csrfGuard(deps.publicUrl, 'X-Portal'), ...jsonBodyOnly(16 * 1024));
  app.post('/api/portal/logout', zValidator('json', portalLogoutBody, invalidHook), async (c) => {
    const token = portalToken(c);
    if (token !== null) await deps.sessions.revoke(token);
    clearPortalCookie(c);
    return c.body(null, 204);
  });
}
