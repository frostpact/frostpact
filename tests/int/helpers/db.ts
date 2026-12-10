import { sql } from 'drizzle-orm';
import { createDb, runMigrations, type Db, type DbHandle } from '../../../src/core/db/client.ts';
import { seedPeople } from '../../helpers/people.ts';

export function testDatabaseUrl(): string {
  return process.env.TEST_DATABASE_URL ?? 'postgres://frostpact:frostpact@127.0.0.1:54329/frostpact_test';
}

/** Drops the schemas of the bot and of drizzle at `url`, then applies the migrations: an empty database of this version. */
export async function resetSchema(url: string): Promise<void> {
  const handle = createDb(url);
  try {
    await handle.db.execute(sql`drop schema if exists public cascade`);
    await handle.db.execute(sql`drop schema if exists drizzle cascade`);
    await handle.db.execute(sql`create schema public`);
    await runMigrations(handle.db);
  } finally {
    await handle.close();
  }
}

export function openTestDb(): DbHandle {
  return createDb(testDatabaseUrl());
}

export async function truncateAll(db: Db): Promise<void> {
  const res = await db.execute<{ tablename: string }>(
    sql`select tablename from pg_tables where schemaname = 'public'`,
  );
  const names = res.rows.map((r) => `"${r.tablename}"`).join(', ');
  if (names.length > 0) await db.execute(sql.raw(`truncate table ${names} restart identity cascade`));
  // The test people (tests/helpers/people.ts): actorOf and personOf ids exist after every truncation.
  await seedPeople(db);
}
