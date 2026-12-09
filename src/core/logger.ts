import { DrizzleQueryError } from 'drizzle-orm';
import pino, { stdSerializers } from 'pino';
import type { DestinationStream, LogFn, Logger } from 'pino';

export type { Logger };

/** Drizzle writes "Failed query: <sql>\nparams: <values>": this is the same message without the values. */
function withoutParams(err: DrizzleQueryError): string {
  return `Failed query: ${err.query}`;
}

/**
 * Postgres errors of class 22 (data exceptions) quote the refused value: after the first colon (22P02 'invalid
 * input syntax for type integer: "…"'), or between double quotes with no colon (22003 'value "…" is out of range
 * for type integer'). Every double-quoted part becomes "[redacted]", then only the part before the first colon is
 * kept.
 */
function withoutValue(code: unknown, message: unknown): unknown {
  if (typeof code !== 'string' || !code.startsWith('22') || typeof message !== 'string') return message;
  const unquoted = message.replaceAll(/"[^"]*"/g, '"[redacted]"');
  const colon = unquoted.indexOf(':');
  return colon === -1 ? unquoted : unquoted.slice(0, colon);
}

/** The URL of an interaction or webhook request carries its token: /interactions/<id>/<token>/…, /webhooks/<app>/<token>/… */
const TOKEN_IN_URL = /(\/(?:interactions|webhooks)\/\d+\/)[^/?#]+/g;

function withoutToken(url: string): string {
  return url.replaceAll(TOKEN_IN_URL, '$1[redacted]');
}

/** The error and its causes: the chain whose messages and stacks pino's serializer joins. */
function causeChain(err: unknown): unknown[] {
  const chain: unknown[] = [];
  let current = err;
  while (typeof (current as { message?: unknown } | null)?.message === 'string' && !chain.includes(current)) {
    chain.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return chain;
}

/**
 * The driver error under a failed query, without `detail`: Postgres quotes the row there ("Key (body)=(…)",
 * "Failing row contains (…)").
 */
function driverError(cause: unknown): { type: unknown; code: unknown; message: unknown } | undefined {
  if (typeof cause !== 'object' || cause === null) return undefined;
  const { code, message } = cause as { code?: unknown; message?: unknown };
  return { type: cause.constructor?.name, code, message: withoutValue(code, message) };
}

/**
 * A failed query as plain data, without its parameters: its type, the SQL, the stack with the message without the
 * values (`Failed query: <sql>`, where to look in the code) and the driver error (type, Postgres code, message without
 * a quoted value). For a log that must not depend on the serializer of its logger.
 */
export function queryFailure(err: DrizzleQueryError): {
  type: 'DrizzleQueryError';
  query: string;
  stack: string | undefined;
  cause: ReturnType<typeof driverError>;
} {
  return {
    type: 'DrizzleQueryError',
    query: err.query,
    stack: err.stack?.replaceAll(err.message, () => withoutParams(err)),
    cause: driverError(err.cause),
  };
}

/**
 * The message of an error, safe to store or post (`jobs.last_error`, #bot-log). A failed query gives its SQL
 * and what the driver says, without the parameters: "Failed query: <sql>: <message> (code <code>)". Any other
 * error gives its own message, any other value its text.
 */
export function errorMessage(err: unknown): string {
  if (!(err instanceof DrizzleQueryError)) return err instanceof Error ? err.message : String(err);
  const cause = driverError(err.cause);
  let message = withoutParams(err);
  if (typeof cause?.message === 'string' && cause.message !== '') message += `: ${cause.message}`;
  if (typeof cause?.code === 'string') message += ` (code ${cause.code})`;
  return message;
}

/**
 * pino's error serializer, without what can be user text or a secret:
 * - the parameters of a failed query (suggestion bodies, ticket forms, nicknames). A DrizzleQueryError carries them
 *   in `params` and in its message, and the first line of its stack is that message; pino copies `params` and joins
 *   the messages and stacks of the error and of its causes. Here each DrizzleQueryError of the chain has its message
 *   replaced, in the joined message and stack, by the one without the values; a failed query loses `params` and
 *   shows its driver error as `cause` (type, Postgres code, message);
 * - the value quoted by a data error of Postgres (class 22), in the joined message and stack too;
 * - the token in the URL of an interaction or webhook request (discord.js errors carry `url`);
 * - the body of the request of a discord.js error (`requestBody`), at any depth (the redact paths of createLogger
 *   only reach one level);
 * - the same for each error of an AggregateError (`aggregateErrors`).
 * Other errors, and values that are not errors, are left as pino logs them.
 */
function serializeErr(err: unknown): unknown {
  const serialized: unknown = stdSerializers.err(err as Error);
  // pino gives back a value that is not an error as it is.
  if (serialized === err || typeof serialized !== 'object' || serialized === null) return serialized;
  const out = serialized as ReturnType<typeof stdSerializers.err>;
  // The body of the failed request of discord.js can name a user: removed from every error, nested ones too.
  delete out.requestBody;
  const errors = (err as { errors?: unknown }).errors;
  if (Array.isArray(errors)) out.aggregateErrors = errors.map(serializeErr);
  if (typeof out.url === 'string') out.url = withoutToken(out.url);
  const failed = causeChain(err).filter((e) => e instanceof DrizzleQueryError);
  if (failed.length === 0) return out;
  for (const q of failed) {
    out.message = out.message.replaceAll(q.message, () => withoutParams(q));
    out.stack = out.stack.replaceAll(q.message, () => withoutParams(q));
    const driver = q.cause as { code?: unknown; message?: unknown } | undefined;
    const shown = withoutValue(driver?.code, driver?.message);
    if (typeof driver?.message === 'string' && typeof shown === 'string' && shown !== driver.message) {
      const raw = driver.message;
      out.message = out.message.replaceAll(raw, () => shown);
      out.stack = out.stack.replaceAll(raw, () => shown);
    }
  }
  if (!(err instanceof DrizzleQueryError)) return out;
  delete out.params;
  return { ...out, cause: driverError(err.cause) };
}

/**
 * A call without a message gets the message of its error from pino (`logger.error(err)` or
 * `logger.error({ err })`): for a failed query, the one without the values.
 */
function messageWithoutParams(this: Logger, args: Parameters<LogFn>, method: LogFn): void {
  const [first, msg] = args;
  const obj = first as { err?: unknown; msg?: unknown } | null | undefined;
  const err = first instanceof Error ? first : obj?.msg === undefined ? obj?.err : undefined;
  if (msg === undefined && err instanceof DrizzleQueryError) {
    return method.apply(this, [first, withoutParams(err)]);
  }
  return method.apply(this, args);
}

/**
 * Writes to stdout unless a destination is given (tests read what is logged). The errors of discord.js carry
 * the body of the failed request (`requestBody`), which can name a user (the author in the answer of
 * /suggestion author): the logger removes it. A failed query is logged without its parameters (above).
 * Errors are serialized the same way under the keys "err" and "error". `onLine` hears the level of every line that is
 * written (the metrics count the warnings and the errors); a level that `level` turns off writes and tells nothing.
 */
export function createLogger(
  level: string,
  destination?: DestinationStream,
  onLine?: (level: number) => void,
): Logger {
  return pino(
    {
      level,
      base: { service: 'frostpact' },
      redact: { paths: ['err.requestBody', '*.requestBody'], remove: true },
      serializers: { err: serializeErr, error: serializeErr },
      hooks: {
        logMethod(args, method, lineLevel) {
          onLine?.(lineLevel);
          messageWithoutParams.call(this, args, method);
        },
      },
    },
    destination,
  );
}
