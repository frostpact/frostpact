import { zValidator } from '@hono/zod-validator';
import type { Context, Hono } from 'hono';
import { newErrorRef } from '../../../core/errors.ts';
import { invalidHook } from '../../../core/web/errors.ts';
import { clientIp, csrfGuard, jsonBodyOnly, rateLimit, RateLimiter } from '../../../core/web/security.ts';
import { asIdentityId, isIdentityId } from '../../../core/identity/types.ts';
import type { WebSubject } from '../../../core/web/sessions.ts';
import { logoutBody } from '../api/schemas.ts';
import { DEFAULT_RETURN_TO, safeReturnTo, signInErrorUrl } from '../auth/loginMethod.ts';
import { clearSessionCookie, sessionToken, setSessionCookie, type AdminEnv } from '../auth/session.ts';
import type { AdminServices } from './services.ts';

/**
 * The auth routes: every login method under /auth/{id}/ with 20 requests a minute per IP, the session
 * once the method knows who signed in, and Sign out.
 */
export function mountAuthRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  // A platform signs who signed in: no sign-in method, no hand-off from the portal, no Sign out (no session, no
  // cookie), so no per-IP limit either: behind the platform every request comes from its IP.
  if (deps.platform !== null) return;
  const signIns = new RateLimiter(deps.signInsPerMinute ?? 20, 60_000);

  // Always a redirect: a failure of the gateway or the database goes to Sign in with a ref
  // in the log. The target is made safe before any session exists, so the last redirect cannot fail. The hand-off from
  // the portal (`viaPortal`) has its own failure code and goes on with a live session of the same subject the
  // browser already has: taps on Staff panel do not use up the 10 sessions of the subject.
  const signIn = async (
    c: Context,
    subject: WebSubject,
    returnTo: string,
    viaPortal: boolean,
  ): Promise<Response> => {
    const target = safeReturnTo(returnTo);
    const now = deps.now();
    let token: string;
    let expiresAt: Date;
    try {
      const check = await s.staff.resolveSubject(subject);
      if (!check.ok) {
        deps.logger.info({ reason: check.reason }, 'admin sign-in refused');
        return c.redirect(signInErrorUrl(check.reason), 302);
      }
      if (viaPortal && (await sameSubjectSession(c, subject, now))) {
        deps.logger.info({ kind: subject.kind, userId: subject.id, reused: true }, 'admin sign-in');
        return c.redirect(target, 302);
      }
      token = await deps.sessions.create('admin', subject, now);
      const session = await deps.sessions.resolve('admin', token, now);
      if (!session) throw new Error('the new session cannot be read back');
      expiresAt = session.expiresAt;
    } catch (err) {
      deps.logger.error({ err, ref: newErrorRef() }, 'admin sign-in failed');
      return c.redirect(signInErrorUrl(viaPortal ? 'unavailable' : 'discord_unavailable'), 302);
    }
    setSessionCookie(c, token, expiresAt, now);
    deps.logger.info({ kind: subject.kind, userId: subject.id }, 'admin sign-in');
    return c.redirect(target, 302);
  };
  /** True when the cookie of the browser opens a live panel session of `subject`, kind and id both. */
  const sameSubjectSession = async (c: Context, subject: WebSubject, now: Date): Promise<boolean> => {
    const current = sessionToken(c);
    if (current === null) return false;
    const session = await deps.sessions.resolve('admin', current, now);
    return session !== null && session.subject.kind === subject.kind && session.subject.id === subject.id;
  };
  const onSubject = (c: Context, subject: WebSubject, returnTo: string) =>
    signIn(c, subject, returnTo, false);
  for (const method of deps.loginMethods) {
    app.use(`/auth/${method.id}/*`, rateLimit(signIns, clientIp));
    method.mount(app, onSubject);
  }

  // The hand-off from the portal: a code of 60 seconds, used at once (the portal opens it
  // itself, never the preview of a chat), opens a session on the identity. Only with the portal module.
  const portal = deps.portal;
  if (portal !== null) {
    app.use('/auth/portal/*', rateLimit(signIns, clientIp));
    app.get('/auth/portal/:code', async (c) => {
      let identityId: string | null;
      try {
        identityId = await portal.loginLinks.consumeHandoff(c.req.param('code'), deps.now());
      } catch (err) {
        deps.logger.error({ err, ref: newErrorRef() }, 'portal hand-off failed');
        return c.redirect(signInErrorUrl('unavailable'), 302);
      }
      if (identityId === null) return c.redirect(signInErrorUrl('portal_expired'), 302);
      return signIn(
        c,
        { kind: 'portal_member', id: identityId },
        c.req.query('returnTo') ?? DEFAULT_RETURN_TO,
        true,
      );
    });
  }

  // Sign out: the CSRF guard of the changes; 204 also when the session was already over.
  app.use('/auth/logout', csrfGuard(new URL(deps.publicUrl).origin), ...jsonBodyOnly());
  app.post('/auth/logout', zValidator('json', logoutBody, invalidHook), async (c) => {
    const token = sessionToken(c);
    if (token !== null) {
      const session = await deps.sessions.resolve('admin', token, deps.now());
      if (session && c.req.valid('json').everywhere) {
        // Both subjects of the person: the Discord user and the identity of the hand-off from the portal.
        const { kind, id } = session.subject;
        await deps.sessions.revokeSubject('admin', kind, id);
        if (kind === 'discord') {
          const identityId = await deps.identities.byDiscord(id);
          if (identityId !== null) await deps.sessions.revokeSubject('admin', 'portal_member', identityId);
        } else if (isIdentityId(id)) {
          const person = await deps.identities.person(asIdentityId(id));
          if (person?.discordUserId)
            await deps.sessions.revokeSubject('admin', 'discord', person.discordUserId);
        }
      }
      await deps.sessions.revoke(token);
    }
    clearSessionCookie(c);
    return c.body(null, 204);
  });
}
