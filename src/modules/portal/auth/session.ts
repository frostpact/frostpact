import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { asIdentityId, isIdentityId, type IdentityId } from '../../../core/identity/types.ts';
import { deviceLabel } from '../../../core/web/device.ts';
import { COOKIE_BASE, PORTAL_SESSION_COOKIE } from '../../../core/web/cookies.ts';
import { ApiError, webStrings } from '../../../core/web/errors.ts';
import type { WebSession, WebSessionStore } from '../../../core/web/sessions.ts';
import { portalStrings } from '../strings.ts';
import type { PortalAuth, PortalPerson } from './portalAuth.ts';

/** The person of a request, set by portalSession. */
export interface PortalContext {
  who: PortalPerson;
  session: WebSession;
  /** The token of the cookie: the key of the per-session limits and of Sign out. Never logged. */
  token: string;
}

export type PortalEnv = { Variables: { portal: PortalContext | null } };

export interface PortalSessionDeps {
  sessions: WebSessionStore;
  auth: PortalAuth;
  now: () => Date;
}

/** The routes that work without a session: the registration and the personal link. */
export const PUBLIC_API = /^\/api\/portal\/(register(\/.*)?|link)$/;

export function setPortalCookie(c: Context, token: string, expiresAt: Date, now: Date): void {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000));
  setCookie(c, PORTAL_SESSION_COOKIE, token, { ...COOKIE_BASE, maxAge });
}

/** A new session of the person (`portal_member`) with the label of the browser, and its cookie. */
export async function openPortalSession(
  sessions: WebSessionStore,
  c: Context,
  identityId: IdentityId,
  now: Date,
): Promise<{ token: string; expiresAt: Date }> {
  const token = await sessions.create(
    'portal',
    { kind: 'portal_member', id: identityId },
    now,
    deviceLabel(c.req.header('User-Agent')),
  );
  const session = await sessions.resolve('portal', token, now);
  if (!session) throw new Error('the new session cannot be read back');
  setPortalCookie(c, token, session.expiresAt, now);
  return { token, expiresAt: session.expiresAt };
}

export function clearPortalCookie(c: Context): void {
  deleteCookie(c, PORTAL_SESSION_COOKIE, COOKIE_BASE);
}

export function portalToken(c: Context): string | null {
  return getCookie(c, PORTAL_SESSION_COOKIE) ?? null;
}

/**
 * Cookie → session → person on every request. Without a valid session the request goes on as
 * `portal: null`: the public routes work, requireUnlessPublic answers 401 to the others. A person who left the
 * server, was erased or is unknown loses the session at once; with the portal closed the session stays and the
 * answer is 403 portal_closed.
 */
export function portalSession(deps: PortalSessionDeps): MiddlewareHandler<PortalEnv> {
  return async (c, next) => {
    const token = portalToken(c);
    if (token === null) {
      c.set('portal', null);
      return next();
    }
    const now = deps.now();
    const session = await deps.sessions.resolve('portal', token, now);
    if (!session) {
      clearPortalCookie(c);
      c.set('portal', null);
      return next();
    }
    const signOut = async () => {
      await deps.sessions.revoke(token);
      clearPortalCookie(c);
      c.set('portal', null);
      return next();
    };
    if (session.subject.kind !== 'portal_member' || !isIdentityId(session.subject.id)) return signOut();
    const check = await deps.auth.resolve(asIdentityId(session.subject.id));
    if (!check.ok) {
      if (check.reason === 'portal_closed') throw new ApiError(403, 'portal_closed', portalStrings.closed);
      return signOut();
    }
    const touched = await deps.sessions.touch(token, session, now);
    // The session slid: the cookie follows it.
    if (touched) setPortalCookie(c, token, touched.expiresAt, now);
    c.set('portal', { who: check.who, session: touched ?? session, token });
    return next();
  };
}

/**
 * The person of a session again, for the streams that last longer than a request: the session is not slid. Null when it
 * is revoked or expired, or the person is gone, left the server or is not a portal member any more.
 */
export async function portalSessionAlive(
  deps: PortalSessionDeps,
  token: string,
): Promise<PortalPerson | null> {
  const session = await deps.sessions.resolve('portal', token, deps.now());
  if (!session || session.subject.kind !== 'portal_member' || !isIdentityId(session.subject.id)) return null;
  const check = await deps.auth.resolve(asIdentityId(session.subject.id));
  return check.ok ? check.who : null;
}

/** 401 signed_out on every route but the public ones, when there is no person. */
export function requireUnlessPublic(): MiddlewareHandler<PortalEnv> {
  return async (c, next) => {
    if (!c.var.portal && !PUBLIC_API.test(c.req.path)) {
      throw new ApiError(401, 'signed_out', webStrings.signedOut);
    }
    await next();
  };
}

/** The person of a request on a route that is not public; for the types of the handlers. */
export function requirePortalPerson(c: Context<PortalEnv>): PortalContext {
  const portal = c.var.portal;
  if (!portal) throw new ApiError(401, 'signed_out', webStrings.signedOut);
  return portal;
}

/** The routes of the approved members: a person who is pending, rejected or without a registration gets 403. */
export function requireApproved(c: Context<PortalEnv>): PortalContext {
  const portal = requirePortalPerson(c);
  if (portal.who.member?.status !== 'approved')
    throw new ApiError(403, 'forbidden', portalStrings.onlyMembers);
  return portal;
}
