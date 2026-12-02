import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import * as schema from './schema.ts';

export type Db = NodePgDatabase<typeof schema>;

export interface DbHandle {
  db: Db;
  pool: pg.Pool;
  close(): Promise<void>;
}

/**
 * Postgres ends a statement of the bot that runs longer than this (57014): a query that hangs on a lock never holds a
 * queue of the chat until the restart.
 */
export const STATEMENT_TIMEOUT_MS = 30_000;

export interface DbOptions {
  /**
   * The limit of every statement on this pool. Null (the migrations): the pool sets no limit, so the default of the role
   * or of the database holds.
   */
  statementTimeoutMs?: number | null;
}

export function createDb(url: string, opts: DbOptions = {}): DbHandle {
  const limit = opts.statementTimeoutMs === undefined ? STATEMENT_TIMEOUT_MS : opts.statementTimeoutMs;
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    connectionTimeoutMillis: 10_000,
    ...(limit !== null && { statement_timeout: limit }),
  });
  const db = drizzle({ client: pool, schema });
  return { db, pool, close: () => pool.end() };
}

export async function runMigrations(db: Db, migrationsFolder = 'drizzle'): Promise<void> {
  await migrate(db, { migrationsFolder });
}

/**
 * The migrations at the start, on a pool of their own without the limit of the statements: an ALTER that waits for a
 * lock must not be cut after 30 seconds. The pool closes when they are done.
 */
export async function migrateDatabase(url: string, migrationsFolder = 'drizzle'): Promise<void> {
  const handle = createDb(url, { statementTimeoutMs: null });
  try {
    await runMigrations(handle.db, migrationsFolder);
  } finally {
    await handle.close();
  }
}

/** The health check gives up a database query after this long (the heartbeat runs every 30 s). */
export const PING_TIMEOUT_MS = 10_000;

/**
 * The health check: `select 1`, given up after `timeoutMs` with pg's per-query `query_timeout` (pg supports it, its types
 * do not declare it). A query that never answers fails the check instead of hanging it, and the pool removes that
 * connection, so the next check gets a fresh one (tests/int/core/db.test.ts).
 */
export async function pingDb(pool: pg.Pool, timeoutMs = PING_TIMEOUT_MS): Promise<boolean> {
  const ping: pg.QueryConfig & { query_timeout: number } = { text: 'select 1', query_timeout: timeoutMs };
  try {
    await pool.query(ping);
    return true;
  } catch {
    return false;
  }
}
