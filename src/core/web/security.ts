import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { ApiError, webStrings } from './errors.ts';

/**
 * Every page and every answer: only the bot's own origin, nothing inline, no frames. Workers are
 * `'none'` unless the app asks: the panel has none, the portal passes `'self'` for its service worker (`/portal/sw.js`).
 * `imgSrc` adds to `'self' data:`: the portal adds `blob:` for the thumbnails of the images about to be sent.
 */
export function securityHeaders(opts: { workerSrc?: string[]; imgSrc?: string[] } = {}): MiddlewareHandler {
  return secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', ...(opts.imgSrc ?? [])],
      fontSrc: ["'self'"],
      connectSrc: ["'self'"],
      manifestSrc: ["'self'"],
      workerSrc: opts.workerSrc ?? ["'none'"],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
    xFrameOptions: 'DENY',
    referrerPolicy: 'no-referrer',
    xContentTypeOptions: 'nosniff',
    strictTransportSecurity: 'max-age=31536000',
    crossOriginOpenerPolicy: 'same-origin',
    crossOriginResourcePolicy: 'same-origin',
    permissionsPolicy: { camera: [], microphone: [], geolocation: [] },
  });
}

/** API and sign-in answers are never cached; a route that set its own header keeps it. */
export function noStore(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store');
  };
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isMutation(method: string): boolean {
  return MUTATING.has(method);
}

/**
 * CSRF: a change needs `X-Admin: 1` and an Origin equal to the panel's, compared as
 * exact strings. A missing Origin is refused. The portal passes its own header, `X-Portal`.
 */
export function csrfGuard(origin: string, header = 'X-Admin'): MiddlewareHandler {
  return async (c, next) => {
    if (isMutation(c.req.method)) {
      if (c.req.header(header) !== '1' || c.req.header('Origin') !== origin) {
        throw new ApiError(403, 'csrf', webStrings.csrf);
      }
    }
    await next();
  };
}

export const MAX_BODY_BYTES = 64 * 1024;

/** At most 64 KB (413), and a body only as JSON (415). */
export function jsonBodyOnly(maxBytes = MAX_BODY_BYTES): MiddlewareHandler[] {
  const limit = bodyLimit({
    maxSize: maxBytes,
    onError: () => {
      throw new ApiError(413, 'too_large', webStrings.tooLarge);
    },
  });
  const json: MiddlewareHandler = async (c, next) => {
    const hasBody = c.req.raw.body !== null && c.req.header('Content-Length') !== '0';
    if (hasBody && !/^application\/json(;|$)/i.test(c.req.header('Content-Type') ?? '')) {
      throw new ApiError(415, 'unsupported', webStrings.unsupported);
    }
    await next();
  };
  return [limit, json];
}

/** Changes a minute per session, in the panel and in the portal. */
export const CHANGES_PER_MINUTE = 60;

/** A sliding window in memory: at most `limit` hits per key in `windowMs`. */
export class RateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly hits = new Map<string, number[]>();

  constructor(limit: number, windowMs: number, now: () => number = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Counts a hit; when the key is over the limit, nothing is counted and the seconds to wait are returned. */
  take(key: string): { ok: true } | { ok: false; retryAfter: number } {
    const now = this.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      const oldest = recent[0] ?? now;
      return { ok: false, retryAfter: Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000)) };
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.sweep(now);
    return { ok: true };
  }

  private sweep(now: number): void {
    for (const [key, times] of this.hits) {
      if (times.every((t) => t <= now - this.windowMs)) this.hits.delete(key);
    }
  }
}

/** A 429 with Retry-After when `key` (null: not limited) is over the limit. */
export function rateLimit(
  limiter: RateLimiter,
  key: (c: Context) => string | null,
  message: string = webStrings.rateLimited,
): MiddlewareHandler {
  return async (c, next) => {
    const k = key(c);
    if (k !== null) {
      const verdict = limiter.take(k);
      if (!verdict.ok) throw new ApiError(429, 'rate_limited', message, { retryAfter: verdict.retryAfter });
    }
    await next();
  };
}

/** The visitor's IP as Cloudflare gives it: the listener is reachable only from the tunnel. */
export function clientIp(c: Context): string {
  return c.req.header('CF-Connecting-IP') ?? 'unknown';
}
