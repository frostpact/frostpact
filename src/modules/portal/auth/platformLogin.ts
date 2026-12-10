import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Logger } from '../../../core/logger.ts';
import { COOKIE_BASE, PORTAL_OAUTH_COOKIE, deriveKey, sign, verify } from '../../../core/web/cookies.ts';
import {
  PLATFORM_IDENTITY_MAX_LENGTH,
  verifyPlatformToken,
  type PlatformAuth,
  type PlatformRefusal,
} from '../../../core/web/platformToken.ts';
import type { LoginMethod, OnSubject } from '../../admin/auth/loginMethod.ts';
import { safePortalReturnTo } from './returnTo.ts';
import type { PortalEnv } from './session.ts';

/** A sign-in must come back from the platform within 10 minutes, as one with Discord. */
export const PLATFORM_NONCE_TTL_MS = 10 * 60_000;

/** Why the callback refused a code, for the log: never the code, the nonce or the `jti`. */
export type PortalPlatformRefusal = PlatformRefusal | 'nonce' | 'reused';

/**
 * The `jti` of the codes already used, each kept until its `exp`: a code is single use. In memory: a restart inside the
 * minute forgets them, and a code is valid for 60 seconds at most and only for this portal.
 */
export class UsedTokens {
  private readonly seen = new Map<string, number>();

  /** True the first time a `jti` is seen (and remembers it until `exp`), false after. Forgets the expired ones. */
  use(jti: string, exp: number, nowS: number): boolean {
    for (const [id, until] of this.seen) if (until <= nowS) this.seen.delete(id);
    if (this.seen.has(jti)) return false;
    this.seen.set(jti, exp);
    return true;
  }

  get size(): number {
    return this.seen.size;
  }
}

export interface PlatformLoginOptions {
  /** The platform: its keys check the codes, its address is where the sign-in starts. */
  platform: PlatformAuth;
  /** PORTAL_PUBLIC_URL: the `aud` the codes must name, and the `to` of the sign-in at the platform. */
  audience: string;
  /** The secret the key of the nonce cookie is derived from (DISCORD_CLIENT_SECRET): no new secret to keep. */
  secret: string;
  errorUrl: (code: 'expired') => string;
  now: () => Date;
  logger: Logger;
  used?: UsedTokens;
}

/** What the nonce cookie holds, signed: the nonce sent to the platform and when the sign-in started (ms). */
interface NonceState {
  n: string;
  t: number;
}

/**
 * Sign-in with a code signed by the hosting platform. /auth/platform/login gives this browser a nonce in a signed cookie
 * and sends it to the platform with the same nonce; the platform signs the person in with Discord and sends the
 * browser to /auth/platform/callback?code=…&returnTo=…. A good code carries the nonce of the cookie of the browser
 * that opens it, so a code made for someone else's browser signs no one in here (login CSRF).
 */
export class PlatformLogin implements LoginMethod<PortalEnv> {
  readonly id = 'platform';
  private readonly opts: PlatformLoginOptions;
  private readonly used: UsedTokens;
  private readonly key: Buffer;

  constructor(opts: PlatformLoginOptions) {
    this.opts = opts;
    this.used = opts.used ?? new UsedTokens();
    this.key = deriveKey(opts.secret, 'portal platform-nonce');
  }

  mount(app: Hono<PortalEnv>, onSubject: OnSubject): void {
    const { platform, audience, errorUrl, now, logger } = this.opts;
    app.get('/auth/platform/login', (c) => {
      const nonce = randomBytes(32).toString('base64url');
      const state: NonceState = { n: nonce, t: now().getTime() };
      const value = sign(Buffer.from(JSON.stringify(state)).toString('base64url'), this.key);
      setCookie(c, PORTAL_OAUTH_COOKIE, value, { ...COOKIE_BASE, maxAge: PLATFORM_NONCE_TTL_MS / 1000 });
      const returnTo = safePortalReturnTo(c.req.query('returnTo'));
      return c.redirect(
        `${platform.url}/auth/sign-in?to=${encodeURIComponent(audience)}` +
          `&returnTo=${encodeURIComponent(returnTo)}&nonce=${nonce}`,
        302,
      );
    });
    app.get('/auth/platform/callback', async (c) => {
      // A refusal sets no cookie: the session and the sign-in in progress of this browser stay as they are.
      const refuse = (reason: PortalPlatformRefusal) => {
        logger.info({ reason }, 'portal platform sign-in refused');
        return c.redirect(errorUrl('expired'), 302);
      };
      const code = c.req.query('code') ?? '';
      // The verifier has no size cap: a long value is refused before it is parsed.
      if (code.length > PLATFORM_IDENTITY_MAX_LENGTH) return refuse('malformed');
      const at = now();
      const result = verifyPlatformToken(code, platform.publicKeys, audience, at);
      if (!result.ok) return refuse(result.reason);
      const expected = this.readNonce(getCookie(c, PORTAL_OAUTH_COOKIE), at);
      if (expected === null || result.claims.nonce === undefined || !sameText(expected, result.claims.nonce))
        return refuse('nonce');
      if (!this.used.use(result.claims.jti, result.claims.exp, Math.floor(at.getTime() / 1000))) {
        return refuse('reused');
      }
      deleteCookie(c, PORTAL_OAUTH_COOKIE, COOKIE_BASE);
      return onSubject(c, { kind: 'discord', id: result.claims.sub }, c.req.query('returnTo') ?? '/portal/');
    });
  }

  /** The nonce of a cookie this portal signed less than 10 minutes ago, or null. */
  private readNonce(cookie: string | undefined, at: Date): string | null {
    const value = cookie ? verify(cookie, this.key) : null;
    if (value === null) return null;
    try {
      const parsed = JSON.parse(Buffer.from(value, 'base64url').toString()) as Partial<NonceState>;
      if (typeof parsed.n !== 'string' || typeof parsed.t !== 'number') return null;
      const age = at.getTime() - parsed.t;
      return age >= 0 && age < PLATFORM_NONCE_TTL_MS ? parsed.n : null;
    } catch {
      return null;
    }
  }
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
