import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type DbHandle } from '../../../src/core/db/client.ts';
import { testDatabaseUrl } from '../helpers/db.ts';

const NAME = 'frostpact_migration_0020_test';

function urlFor(db: string): string {
  const u = new URL(testDatabaseUrl());
  u.pathname = `/${db}`;
  return u.toString();
}

/** A copy of drizzle/ whose journal stops at `lastTag`: migrate() then stops there. */
function migrationsUpTo(lastTag: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'test-mig-'));
  cpSync('drizzle', dir, { recursive: true });
  const journalPath = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
  const end = journal.entries.findIndex((e) => e.tag === lastTag);
  journal.entries = journal.entries.slice(0, end + 1);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

const NINE = ['en', 'ru', 'tr', 'zh-CN', 'de', 'fr', 'es', 'pt-BR', 'it'];
// The three columns with a language and their check; the rows are made in Russian before the 0020.
const TABLES = ['portal_prefs', 'push_subscriptions', 'calendar_tokens'] as const;

describe('migration 0020: the five new languages of the portal', () => {
  let admin: DbHandle;
  let h: DbHandle;
  let dir: string;

  beforeAll(async () => {
    admin = createDb(testDatabaseUrl());
    // FORCE: a connection the pool has just closed may still be ending on the server.
    await admin.db.execute(sql.raw(`drop database if exists ${NAME} with (force)`));
    await admin.db.execute(sql.raw(`create database ${NAME}`));
    h = createDb(urlFor(NAME));
    dir = migrationsUpTo('0019_bridge_forwarded');
    await runMigrations(h.db, dir);
    const id = (await h.db.execute<{ id: string }>(sql`insert into identities default values returning id`))
      .rows[0]!.id;
    await h.db
      .execute(sql`insert into web_sessions (token_hash, area, subject_kind, subject_id, last_seen_at, expires_at)
        values ('s1', 'portal', 'portal_member', ${id}, now(), now() + interval '1 day')`);
    await h.db.execute(sql`insert into portal_prefs (identity_id, language) values (${id}, 'ru')`);
    await h.db
      .execute(sql`insert into push_subscriptions (identity_id, session_hash, endpoint, p256dh, auth, language)
        values (${id}, 's1', 'https://push.example.org/1', 'k', 'a', 'ru')`);
    await h.db.execute(
      sql`insert into calendar_tokens (identity_id, token_hash, language) values (${id}, 'c1', 'ru')`,
    );
  }, 30_000);

  afterAll(async () => {
    // beforeAll may stop before opening these: the guards keep its error the one the run shows.
    // The cleanup gets the time of the setup: in a full run, dropping the database once took more than 10 seconds.
    await (h as DbHandle | undefined)?.close();
    const server = admin as DbHandle | undefined;
    if (server) {
      await server.db.execute(sql.raw(`drop database if exists ${NAME} with (force)`));
      await server.close();
    }
    const folder = dir as string | undefined;
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
  }, 30_000);

  const setLanguage = (table: (typeof TABLES)[number], language: string) =>
    h.db.execute(sql.raw(`update ${table} set language = '${language}'`));

  it('widens the three checks on a database with the 0019: the rows stay, a new language passes, others do not', async () => {
    for (const table of TABLES) await expect(setLanguage(table, 'de'), table).rejects.toThrow();
    await runMigrations(h.db);
    for (const table of TABLES) {
      const rows = await h.db.execute<{ language: string }>(sql.raw(`select language from ${table}`));
      expect(rows.rows, table).toEqual([{ language: 'ru' }]);
      for (const language of NINE) await setLanguage(table, language);
      await expect(setLanguage(table, 'pl'), table).rejects.toThrow();
      await setLanguage(table, 'pt-BR');
      expect((await h.db.execute(sql.raw(`select language from ${table}`))).rows, table).toEqual([
        { language: 'pt-BR' },
      ]);
    }
    const checks = await h.db.execute<{ name: string }>(
      sql`select conname as name from pg_constraint where contype = 'c' and conname like '%language' order by 1`,
    );
    expect(checks.rows.map((r) => r.name)).toEqual([
      'calendar_tokens_language',
      'portal_prefs_language',
      'push_subscriptions_language',
    ]);
  });
});
