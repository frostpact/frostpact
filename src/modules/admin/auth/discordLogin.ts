import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context, Env, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Logger } from '../../../core/logger.ts';
import { ADMIN_OAUTH_COOKIE, COOKIE_BASE, deriveKey, sign, verify } from '../../../core/web/cookies.ts';
import { callbackQuery } from '../api/schemas.ts';
import type { SignInError } from '../api/types.ts';
import { safeReturnTo, signInErrorUrl, type LoginMethod, type OnSubject } from './loginMethod.ts';

export const DISCORD_AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
export const DISCORD_API = 'https://discord.com/api/v10';
/** A sign-in must come back within 10 minutes. */
export const STATE_TTL_MS = 10 * 60_000;
const DISCORD_TIMEOUT_MS = 10_000;

/** What changes between the panel and the portal: the cookie and the key of the state, the safe targets. */
export interface DiscordLoginArea {
  stateCookie: string;
  /** The HKDF info of the key of the state: one key per area. */
  keyInfo: string;
  safeReturnTo: (value: string | undefined | null) => string;
  errorUrl: (code: SignInError) => string;
}

export const ADMIN_DISCORD_AREA: DiscordLoginArea = {
  stateCookie: ADMIN_OAUTH_COOKIE,
  keyInfo: 'admin oauth-state',
  safeReturnTo,
  errorUrl: signInErrorUrl,
};

export interface DiscordLoginOptions {
  /** The panel by default. */
  area?: DiscordLoginArea;
  /** The id of the Discord application (client.application.id after the ready): no DISCORD_CLIENT_ID. */
  clientId: () => string;
  clientSecret: string;
  /** ADMIN_PUBLIC_URL: the redirect goes back to {publicUrl}/auth/discord/callback. */
  publicUrl: string;
  logger: Logger;
  /** Replaced by a fake Discord in the tests. */
  fetch?: typeof fetch;
  now?: () => Date;
}

interface OAuthState {
  /** The state sent to Discord. */
  s: string;
  /** Where to go back. */
  r: string;
  /** When the sign-in started (ms). */
  t: number;
}

/** Discord did not answer, or answered with a server error: never shown to the user beyond its code. */
class DiscordDown extends Error {}
/** Discord refused a call (a 4xx other than 429: a used code, a wrong client secret): already logged. */
class DiscordRefused extends Error {}

/**
 * Sign-in with Discord, authorization code with the `identify` scope only. Only the user id
 * is kept; the access token is revoked at once and never stored. Nothing of the code, the state, the token or the
 * cookie is ever logged.
 */
export class DiscordLogin implements LoginMethod {
  readonly id = 'discord';
  private readonly opts: DiscordLoginOptions;
  private readonly area: DiscordLoginArea;
  private readonly key: Buffer;
  private readonly fetch: typeof fetch;
  private readonly now: () => Date;

  constructor(opts: DiscordLoginOptions) {
    this.opts = opts;
    this.area = opts.area ?? ADMIN_DISCORD_AREA;
    this.key = deriveKey(opts.clientSecret, this.area.keyInfo);
    this.fetch = opts.fetch ?? fetch;
    this.now = opts.now ?? (() => new Date());
  }

  mount<E extends Env>(app: Hono<E>, onSubject: OnSubject): void {
    app.get('/auth/discord/login', (c) => this.start(c));
    app.get('/auth/discord/callback', (c) => this.finish(c, onSubject));
  }

  private get redirectUri(): string {
    return `${this.opts.publicUrl}/auth/discord/callback`;
  }

  start(c: Context): Response {
    const state = randomBytes(32).toString('base64url');
    const payload: OAuthState = {
      s: state,
      r: this.area.safeReturnTo(c.req.query('returnTo')),
      t: this.now().getTime(),
    };
    const value = sign(Buffer.from(JSON.stringify(payload)).toString('base64url'), this.key);
    setCookie(c, this.area.stateCookie, value, { ...COOKIE_BASE, maxAge: STATE_TTL_MS / 1000 });
    const url = new URL(DISCORD_AUTHORIZE_URL);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.opts.clientId());
    url.searchParams.set('scope', 'identify');
    url.searchParams.set('state', state);
    url.searchParams.set('redirect_uri', this.redirectUri);
    url.searchParams.set('prompt', 'none');
    return c.redirect(url.toString(), 302);
  }

  async finish(c: Context, onSubject: OnSubject): Promise<Response> {
    const cookie = getCookie(c, this.area.stateCookie);
    deleteCookie(c, this.area.stateCookie, COOKIE_BASE);
    const fail = (code: SignInError) => c.redirect(this.area.errorUrl(code), 302);
    const query = callbackQuery.safeParse(c.req.query());
    if (!query.success) return fail('expired');
    if ('error' in query.data)
      return fail(query.data.error === 'access_denied' ? 'denied' : 'discord_unavailable');
    const saved = this.readState(cookie);
    if (!saved || !sameText(saved.s, query.data.state)) return fail('expired');
    let userId: string;
    try {
      userId = await this.identify(query.data.code);
    } catch (err) {
      // The failures of the Discord calls are logged where they happen; anything else is logged here. The page
      // keeps its fixed set of codes (no code for a wrong client secret: the log says it).
      if (err instanceof DiscordDown) return fail('discord_unavailable');
      if (!(err instanceof DiscordRefused)) this.opts.logger.warn({ err }, 'Discord sign-in failed');
      return fail('expired');
    }
    return onSubject(c, { kind: 'discord', id: userId }, saved.r);
  }

  private readState(cookie: string | undefined): OAuthState | null {
    const value = cookie ? verify(cookie, this.key) : null;
    if (value === null) return null;
    try {
      const parsed = JSON.parse(Buffer.from(value, 'base64url').toString()) as Partial<OAuthState>;
      if (typeof parsed.s !== 'string' || typeof parsed.r !== 'string' || typeof parsed.t !== 'number')
        return null;
      const age = this.now().getTime() - parsed.t;
      return age >= 0 && age < STATE_TTL_MS
        ? { s: parsed.s, r: this.area.safeReturnTo(parsed.r), t: parsed.t }
        : null;
    } catch {
      return null;
    }
  }

  /** Code → access token → user id; the token is revoked right after (best effort). */
  private async identify(code: string): Promise<string> {
    const token = await this.call('/oauth2/token', {
      method: 'POST',
      headers: this.formHeaders(),
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.redirectUri }),
    });
    const accessToken = (token as { access_token?: unknown }).access_token;
    // Only the characters of a bearer token (RFC 6750) go in a header: another value would make fetch fail with an
    // error that quotes the header, token included.
    if (typeof accessToken !== 'string' || !ACCESS_TOKEN.test(accessToken)) {
      this.opts.logger.warn({ path: '/oauth2/token' }, 'Discord answered without a valid access token');
      if (typeof accessToken === 'string') void this.revoke(accessToken);
      throw new DiscordDown('no access token');
    }
    try {
      const user = await this.call('/users/@me', { headers: { Authorization: `Bearer ${accessToken}` } });
      const id = (user as { id?: unknown }).id;
      if (typeof id !== 'string' || !/^\d{17,20}$/.test(id)) {
        this.opts.logger.warn({ path: '/users/@me' }, 'Discord answered without a user id');
        throw new DiscordDown('no user id');
      }
      return id;
    } finally {
      void this.revoke(accessToken);
    }
  }

  private async revoke(accessToken: string): Promise<void> {
    try {
      await this.call('/oauth2/token/revoke', {
        method: 'POST',
        headers: this.formHeaders(),
        body: new URLSearchParams({ token: accessToken, token_type_hint: 'access_token' }),
      });
    } catch {
      this.opts.logger.warn('could not revoke a Discord access token');
    }
  }

  private formHeaders(): Record<string, string> {
    const basic = Buffer.from(`${this.opts.clientId()}:${this.opts.clientSecret}`).toString('base64');
    return { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' };
  }

  /**
   * A JSON answer of the Discord API. Network, timeout, 429 and 5xx: DiscordDown; another 4xx: DiscordRefused. Each
   * failure logs a warn with the path and the status (or the network error), never the body, the headers or a token.
   */
  private async call(path: string, init: RequestInit): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetch(`${DISCORD_API}${path}`, {
        ...init,
        signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS),
      });
    } catch (err) {
      // The name of the error and the code of its cause, not its message: a message can quote a request header.
      this.opts.logger.warn({ path, error: failure(err) }, 'Discord did not answer');
      throw new DiscordDown(`no answer from ${path}`);
    }
    if (!res.ok) {
      this.opts.logger.warn({ path, status: res.status }, 'Discord answered with an error');
      if (res.status === 429 || res.status >= 500) throw new DiscordDown(`${path}: ${res.status}`);
      throw new DiscordRefused(`${path}: ${res.status}`);
    }
    return res.status === 204 ? {} : await res.json().catch(() => ({}));
  }
}

const ACCESS_TOKEN = /^[A-Za-z0-9\-._~+/]+=*$/;

/** A failed fetch without its message, e.g. { name: 'TypeError', code: 'ECONNRESET' } or { name: 'TimeoutError' }. */
function failure(err: unknown): { name: string; code?: string } {
  const e = err as { name?: unknown; cause?: { code?: unknown } } | null;
  const name = typeof e?.name === 'string' ? e.name : typeof err;
  const code = e?.cause?.code;
  return typeof code === 'string' ? { name, code } : { name };
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
