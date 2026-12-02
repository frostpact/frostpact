import { sql } from 'drizzle-orm';
import { createDb, runMigrations } from '../../src/core/db/client.ts';
import { testDatabaseUrl } from './helpers/db.ts';

export default async function setup(): Promise<void> {
  const handle = createDb(testDatabaseUrl());
  try {
    await handle.db.execute(sql`drop schema if exists public cascade`);
    await handle.db.execute(sql`drop schema if exists drizzle cascade`);
    await handle.db.execute(sql`create schema public`);
    await runMigrations(handle.db);
  } finally {
    await handle.close();
  }
}
