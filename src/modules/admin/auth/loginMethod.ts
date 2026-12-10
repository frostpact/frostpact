import type { Context, Env, Hono } from 'hono';
import type { WebSubject } from '../../../core/web/sessions.ts';
import type { SignInError } from '../api/types.ts';
import type { AdminEnv } from './session.ts';

/** What a login method calls once it knows who signed in: checks the staff, creates the session, redirects. */
export type OnSubject = (c: Context, subject: WebSubject, returnTo: string) => Promise<Response>;

/**
 * A way to sign in: its routes live under /auth/{id}/. The modules build the list themselves: the panel mounts
 * DiscordLogin, or nothing in platform mode (PLATFORM_PUBLIC_KEY and PLATFORM_URL, where the platform signs each
 * request); the portal mounts DiscordLogin, or PlatformLogin in platform mode. No other variable or option adds one.
 */
export interface LoginMethod<E extends Env = AdminEnv> {
  id: string;
  mount(app: Hono<E>, onSubject: OnSubject): void;
}

export const DEFAULT_RETURN_TO = '/admin/overview';
// No whitespace and no control character (C0, DEL) anywhere: the value ends up in a Location header.
const RETURN_TO = /^\/admin(\/[^?#\s\u0000-\u001f\u007f-\u009f]*)?(\?[^#\s\u0000-\u001f\u007f-\u009f]*)?$/;

/**
 * A deep link of the staff area to go back to after the sign-in; anything else becomes the
 * overview: whitespace or control characters, a backslash (a browser reads it as /), a path that does not decode,
 * and dot segments that would leave /admin, also percent-encoded (`/admin/%2e%2e/api`).
 */
export function safeReturnTo(value: string | undefined | null): string {
  if (!value || value.length > 512 || value.startsWith('//') || !RETURN_TO.test(value))
    return DEFAULT_RETURN_TO;
  let path: string;
  try {
    path = decodeURIComponent(value.split('?')[0] ?? '');
  } catch {
    return DEFAULT_RETURN_TO;
  }
  if (path.includes('\\') || path.split('/').some((part) => part === '.' || part === '..'))
    return DEFAULT_RETURN_TO;
  return value;
}

export function signInErrorUrl(code: SignInError): string {
  return `/admin/login?error=${code}`;
}
