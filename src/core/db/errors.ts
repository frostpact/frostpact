/** What node-postgres puts on its errors, and Drizzle's DrizzleQueryError around them (`cause`). */
interface PgErrorLike {
  code?: unknown;
  constraint?: unknown;
  cause?: unknown;
}

/**
 * True when `err`, or one of its causes (Drizzle wraps driver errors in DrizzleQueryError), is a Postgres unique
 * violation. With `constraint`, only a violation of that constraint (or unique index) counts: node-postgres gives
 * its name in `constraint`.
 */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 5; depth++) {
    if (typeof current !== 'object' || current === null) return false;
    const e = current as PgErrorLike;
    if (e.code === '23505') return constraint === undefined || e.constraint === constraint;
    current = e.cause;
  }
  return false;
}
