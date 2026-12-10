import type { KeyObject } from 'node:crypto';
import type { Hono } from 'hono';
import type { Logger } from '../../../core/logger.ts';
import { PLATFORM_IDENTITY_MAX_LENGTH, verifyPlatformToken } from '../../../core/web/platformToken.ts';
import type { LoginMethod, OnSubject } from '../../admin/auth/loginMethod.ts';
import type { PortalEnv } from './session.ts';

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
  /** The public keys of the platform (PlatformAuth.publicKeys). */
  keys: readonly KeyObject[];
  /** PORTAL_PUBLIC_URL: the `aud` the codes must name. */
  audience: string;
  errorUrl: (code: 'expired') => string;
  now: () => Date;
  logger: Logger;
  used?: UsedTokens;
}

/**
 * Sign-in with a code signed by the hosting platform: the platform signs the person in with Discord and sends them
 * to /auth/platform/callback?code=…&returnTo=…; a good code is who signed in.
 */
export class PlatformLogin implements LoginMethod<PortalEnv> {
  readonly id = 'platform';
  private readonly opts: PlatformLoginOptions;
  private readonly used: UsedTokens;

  constructor(opts: PlatformLoginOptions) {
    this.opts = opts;
    this.used = opts.used ?? new UsedTokens();
  }

  mount(app: Hono<PortalEnv>, onSubject: OnSubject): void {
    const { keys, audience, errorUrl, now, logger } = this.opts;
    app.get('/auth/platform/callback', async (c) => {
      const refuse = (reason: string) => {
        logger.info({ reason }, 'portal platform sign-in refused');
        return c.redirect(errorUrl('expired'), 302);
      };
      const code = c.req.query('code') ?? '';
      // The verifier has no size cap: a long value is refused before it is parsed.
      if (code.length > PLATFORM_IDENTITY_MAX_LENGTH) return refuse('malformed');
      const at = now();
      const result = verifyPlatformToken(code, keys, audience, at);
      if (!result.ok) return refuse(result.reason);
      if (!this.used.use(result.claims.jti, result.claims.exp, Math.floor(at.getTime() / 1000))) {
        return refuse('reused');
      }
      return onSubject(c, { kind: 'discord', id: result.claims.sub }, c.req.query('returnTo') ?? '/portal/');
    });
  }
}
