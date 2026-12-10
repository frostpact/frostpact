import type { KeyObject } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { previewOwner } from '../../../core/actor.ts';
import type { MemberInfo } from '../../../core/gateway/types.ts';
import type { Actor } from '../../../core/permissions.ts';
import type { Logger } from '../../../core/logger.ts';
import { ADMIN_SESSION_COOKIE, COOKIE_BASE } from '../../../core/web/cookies.ts';
import { ApiError, webStrings } from '../../../core/web/errors.ts';
import {
  PLATFORM_IDENTITY_HEADER,
  PLATFORM_IDENTITY_MAX_LENGTH,
  verifyPlatformToken,
} from '../../../core/web/platformToken.ts';
import type { WebSessionStore, WebSubject } from '../../../core/web/sessions.ts';
import type { StaffAuth } from './staff.ts';

/** The staff member of a request, set by requireStaff. */
export interface StaffContext {
  actor: Actor;
  /** The Discord member; null for a member of the portal without Discord. */
  info: MemberInfo | null;
  /** The name the panel shows: the Discord display name, or the main nickname. */
  name: string;
  /** Who is signed in: the Discord user, or the identity of a session opened from the portal. */
  subject: WebSubject;
  /** When the session of the panel ends; null when a hosting platform signs in the staff (no session of our own). */
  sessionExpiresAt: Date | null;
  /** The key of the per-session limits and of the stream: the token of the cookie, or `platform:<sub>`. Never logged. */
  token: string;
}

export type AdminEnv = { Variables: { staff: StaffContext } };

export interface SessionDeps {
  sessions: WebSessionStore;
  staff: StaffAuth;
  logger: Logger;
  now: () => Date;
}

/** The platform that signs who signed in: its public key (see platformKey) and its address. */
export interface PlatformAuth {
  key: KeyObject;
  url: string;
}

export function setSessionCookie(c: Context, token: string, expiresAt: Date, now: Date): void {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000));
  setCookie(c, ADMIN_SESSION_COOKIE, token, { ...COOKIE_BASE, maxAge });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, ADMIN_SESSION_COOKIE, COOKIE_BASE);
}

export function sessionToken(c: Context): string | null {
  return getCookie(c, ADMIN_SESSION_COOKIE) ?? null;
}

/**
 * Cookie → session → staff on every request. A user who left the server or lost R4, R5 and
 * Admin, or (a member of the portal) was erased or is shut out by the closed portal loses the session at once: the row
 * is deleted and the caller answers 401 signed_out. `slide: false` for the checks of an open stream, which never
 * lengthen the session.
 */
export async function resolveStaff(
  deps: SessionDeps,
  token: string | null,
  slide: boolean,
  now: Date,
): Promise<{ staff: StaffContext; slid: boolean } | null> {
  if (token === null) return null;
  const session = await deps.sessions.resolve('admin', token, now);
  if (!session) return null;
  const staff = await deps.staff.resolveSubject(session.subject);
  if (!staff.ok) {
    await deps.sessions.revoke(token);
    return null;
  }
  const touched = slide ? await deps.sessions.touch(token, session, now) : null;
  return {
    staff: {
      actor: staff.actor,
      info: staff.info,
      name: staff.name,
      subject: session.subject,
      sessionExpiresAt: (touched ?? session).expiresAt,
      token,
    },
    slid: touched !== null,
  };
}

/**
 * The identity of a request in platform mode: the header is checked on its own, every time, and the instance decides
 * whether the person is staff. A refusal is logged with its reason, never with the token.
 */
export async function resolvePlatformStaff(
  deps: SessionDeps,
  platform: PlatformAuth,
  audience: string,
  header: string | null,
  now: Date,
): Promise<StaffContext | null> {
  if (header === null) return null;
  const verdict =
    header.length > PLATFORM_IDENTITY_MAX_LENGTH
      ? ({ ok: false, reason: 'malformed' } as const)
      : verifyPlatformToken(header, platform.key, audience, now);
  if (!verdict.ok) {
    deps.logger.info({ reason: verdict.reason }, 'platform identity refused');
    return null;
  }
  const subject: WebSubject = { kind: 'discord', id: verdict.claims.sub };
  const staff = await deps.staff.resolveSubject(subject);
  if (!staff.ok) {
    deps.logger.info({ reason: staff.reason, userId: subject.id }, 'platform identity refused');
    return null;
  }
  return {
    actor: staff.actor,
    info: staff.info,
    name: staff.name,
    subject,
    sessionExpiresAt: null,
    token: `platform:${verdict.claims.sub}`,
  };
}

/**
 * The staff of the request. With a platform, only its header counts (cookies are never read, set or cleared);
 * without one, the session cookie. `audience` is the public address of the panel the platform signs for.
 */
export function requireStaff(
  deps: SessionDeps,
  platform: PlatformAuth | null,
  audience: string,
): MiddlewareHandler<AdminEnv> {
  return async (c, next) => {
    const now = deps.now();
    if (platform !== null) {
      const staff = await resolvePlatformStaff(
        deps,
        platform,
        audience,
        c.req.header(PLATFORM_IDENTITY_HEADER) ?? null,
        now,
      );
      if (!staff) throw new ApiError(401, 'signed_out', webStrings.signedOut);
      c.set('staff', staff);
      await next();
      return;
    }
    const token = sessionToken(c);
    const resolved = await resolveStaff(deps, token, true, now);
    if (!resolved) {
      if (token !== null) clearSessionCookie(c);
      throw new ApiError(401, 'signed_out', webStrings.signedOut);
    }
    // The session slid: the cookie follows it.
    if (resolved.slid && resolved.staff.sessionExpiresAt !== null)
      setSessionCookie(c, resolved.staff.token, resolved.staff.sessionExpiresAt, now);
    c.set('staff', resolved.staff);
    await next();
  };
}

/** Who owns a preview of Add member: see previewOwner. */
export function staffOwner(staff: Pick<StaffContext, 'actor'>): string {
  return previewOwner(staff.actor);
}
