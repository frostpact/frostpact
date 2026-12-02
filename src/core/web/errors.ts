import { DrizzleQueryError } from 'drizzle-orm';
import type { ErrorHandler, MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { HTTPException } from 'hono/http-exception';
import { matchedRoutes } from 'hono/route';
import { PORTAL_TOKEN } from '../identity/types.ts';
import { newErrorRef, UserFacingError } from '../errors.ts';
import { queryFailure, type Logger } from '../logger.ts';
import { coreStrings } from '../strings.ts';
import type { ApiErrorBody, ApiErrorCode } from './apiTypes.ts';

/** The English texts of the web layer. */
export const webStrings = {
  invalid: 'Check the highlighted fields.',
  signedOut: 'Your session has ended. Sign in again.',
  csrf: 'This request was refused. Reload the page and try again.',
  tooLarge: 'This request is too large.',
  unsupported: 'Send the data as JSON.',
  rateLimited: 'Too many changes in a short time. Wait a minute and try again.',
  tooManyStreams: 'Too many panel tabs are open. Close one and reload the page.',
  starting: 'The bot is starting. Try again in a minute.',
  notFound: 'Not found.',
} as const;

/** An answer of the API that is not a success: the handler throws it, the error handler writes it. */
export class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: ApiErrorCode;
  readonly fields: Record<string, string> | undefined;
  /** The values of the placeholders of the portal text of the code (the time of a silence). */
  readonly params: Record<string, string | number> | undefined;
  /** Seconds, for a 429 or a 503. */
  readonly retryAfter: number | undefined;

  constructor(
    status: ContentfulStatusCode,
    code: ApiErrorCode,
    message: string,
    extra: {
      fields?: Record<string, string>;
      params?: Record<string, string | number>;
      retryAfter?: number;
    } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = extra.fields;
    this.params = extra.params;
    this.retryAfter = extra.retryAfter;
  }
}

interface ZodLikeIssue {
  path: readonly PropertyKey[];
  message: string;
}

/**
 * The hook of every zValidator: a refused query or body is a 400 `invalid` with the message of the first issue of
 * each field. Nothing of the input is echoed.
 */
export function invalidHook(
  result: { success: true } | { success: false; error: { issues: readonly ZodLikeIssue[] } },
): void {
  if (result.success) return;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = issue.path.map(String).join('.') || '_';
    fields[key] ??= issue.message;
  }
  throw new ApiError(400, 'invalid', webStrings.invalid, { fields });
}

/** Which text a service error shows on the web. */
export interface ServiceErrorRules {
  /** The messages of UserFacingError that mean "not allowed": 403 forbidden. */
  permissionMessages: readonly string[];
  /** The message of every 403 forbidden of a service; left out, the message of the service (the panel). */
  forbiddenMessage?: string;
  /** Discord markup → plain text (plainText with the names of the server). */
  plain: (text: string) => string;
}

/**
 * Every failure as JSON `{ error: { code, message, ref?, fields? } }`. A 500 gets a ref, logged with the error,
 * never with the request. A failed query is logged as its SQL and driver error only: its parameters (a reject
 * reason, a nickname) are in `params` and in its message and stack, and the handler does not count on the serializer
 * of the logger to drop them. Any other error is logged as it is (the serializer of createLogger drops the bodies of
 * discord.js requests).
 */
export function apiErrorHandler(logger: Logger, rules: ServiceErrorRules): ErrorHandler {
  return (err, c) => {
    const body = (code: ApiErrorCode, message: string, extra: Partial<ApiErrorBody['error']> = {}) => ({
      error: { code, message, ...extra },
    });
    if (err instanceof ApiError) {
      if (err.retryAfter !== undefined) c.header('Retry-After', String(err.retryAfter));
      return c.json(
        body(err.code, err.message, {
          ...(err.fields && { fields: err.fields }),
          ...(err.params && { params: err.params }),
        }),
        err.status,
      );
    }
    if (err instanceof UserFacingError) {
      if (rules.permissionMessages.includes(err.message))
        return c.json(body('forbidden', rules.forbiddenMessage ?? err.message), 403);
      const { detail } = err;
      const extra = detail ? { key: detail.key, ...(detail.params && { params: detail.params }) } : {};
      return c.json(body('rejected', rules.plain(err.message), extra), 422);
    }
    if (err instanceof HTTPException && err.status < 500) {
      // Malformed JSON from the validator: the same answer as a refused body.
      if (err.status === 413) return c.json(body('too_large', webStrings.tooLarge), 413);
      return c.json(body('invalid', webStrings.invalid), 400);
    }
    const ref = newErrorRef();
    const logged = err instanceof DrizzleQueryError ? queryFailure(err) : err;
    logger.error({ err: logged, ref, method: c.req.method, route: routeOf(c) }, 'web request failed');
    return c.json(body('error', coreStrings.genericError(ref), { ref }), 500);
  };
}

/** The registered path of the route that answered (`/api/admin/members/:id`), never the URL with its values. */
export function routeOf(c: Parameters<MiddlewareHandler>[0]): string {
  const route = matchedRoutes(c)
    .filter((r) => r.method !== 'ALL')
    .at(-1);
  return route?.path ?? 'unmatched';
}

/** One debug line per request: method, route, status, time. Never the query string, a header, a cookie or a body. */
export function requestLog(logger: Logger): MiddlewareHandler {
  return async (c, next) => {
    const started = performance.now();
    await next();
    logger.debug(
      {
        method: c.req.method,
        route: routeOf(c),
        status: c.res.status,
        ms: Math.round(performance.now() - started),
      },
      'web request',
    );
  };
}

/** The names plainText puts in place of Discord mentions. */
export interface NameLookup {
  user(id: string): string | null;
  channel(id: string): string | null;
  /** A person without Discord, by identity id. Optional so the lookups already written keep compiling. */
  portal?(id: string): string | null;
}

const pad = (n: number) => String(n).padStart(2, '0');
function utcStamp(seconds: number): string {
  const d = new Date(seconds * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/**
 * A bot message as plain text for the web: mentions become names, timestamps UTC dates,
 * and the markdown of Discord (bold, code, underscores, the escapes of plain()) goes away.
 */
export function plainText(text: string, names: NameLookup): string {
  return text
    .replaceAll(/<@!?(\d+)>/g, (_, id: string) => `@${names.user(id) ?? id}`)
    .replaceAll(PORTAL_TOKEN, (_, id: string) => `@${names.portal?.(id) ?? 'portal member'}`)
    .replaceAll(/<@&\d+>/g, '@role')
    .replaceAll(/<#(\d+)>/g, (_, id: string) => `#${names.channel(id) ?? 'channel'}`)
    .replaceAll(/<t:(-?\d+)(?::[tTdDfFR])?>/g, (_, s: string) => utcStamp(Number(s)))
    .replaceAll('**', '')
    .replaceAll('__', '')
    .replaceAll('`', '')
    .replaceAll(/(^|[\s(])_([^_\s][^_]*?)_(?=$|[\s).,:;!?])/g, '$1$2')
    .replaceAll(/\\([\\*_`~|[\]>#-])/g, '$1');
}
