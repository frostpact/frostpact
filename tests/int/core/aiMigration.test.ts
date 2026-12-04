import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DrizzleQueryError, sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiLedger } from '../../../src/core/ai/ledger.ts';
import { createDb, runMigrations, type DbHandle } from '../../../src/core/db/client.ts';
import { usage } from '../../fakes/fakeTranslator.ts';
import { testDatabaseUrl } from '../helpers/db.ts';

const NAME = 'frostpact_migration_ai_test';
/** The migration of this change, found by its name: its number depends on the migrations merged before it. */
const TAG = '_ai_settings_usage';

function urlFor(db: string): string {
  const u = new URL(testDatabaseUrl());
  u.pathname = `/${db}`;
  return u.toString();
}

/** A copy of drizzle/ whose journal stops before the migration named `suffix`: migrate() then stops there. */
function migrationsBefore(suffix: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'test-mig-'));
  cpSync('drizzle', dir, { recursive: true });
  const journalPath = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex((e) => e.tag.endsWith(suffix));
  if (at < 0) throw new Error(`no migration ${suffix} in the journal`);
  journal.entries = journal.entries.slice(0, at);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

const rows = async (h: DbHandle, query: SQL) => (await h.db.execute(query)).rows;

/** The Postgres error a statement fails with (its code and the constraint it broke). */
async function rejection(h: DbHandle, query: SQL): Promise<unknown> {
  const err = await h.db.execute(query).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(DrizzleQueryError);
  return (err as DrizzleQueryError).cause;
}

describe('migration ai_settings_usage, on the data of an installation that translates', () => {
  let admin: DbHandle;
  let h: DbHandle;
  let dir: string;

  beforeAll(async () => {
    admin = createDb(testDatabaseUrl());
    // FORCE: a connection the pool has just closed may still be ending on the server.
    await admin.db.execute(sql.raw(`drop database if exists ${NAME} with (force)`));
    await admin.db.execute(sql.raw(`create database ${NAME}`));
    h = createDb(urlFor(NAME));
    dir = migrationsBefore(TAG);
    await runMigrations(h.db, dir);
    // Three months of translations as a running installation has them: a quiet month, a month that reached 80% and
    // then the budget, the month under way. Large token counts, six decimals of dollars.
    await h.db
      .execute(sql`insert into ai_usage (month, input_tokens, output_tokens, cost_usd, warned_at, exhausted_at) values
      ('2026-10-01', 1200000, 150000, 0.195000, null, null),
      ('2026-11-01', 91000000, 11000000, 14.450123, '2026-11-20T10:00:00Z', '2026-11-28T18:30:00Z'),
      ('2026-12-01', 300000, 40000, 0.050001, null, null)`);
    const id = (await h.db.execute<{ id: string }>(sql`insert into identities default values returning id`))
      .rows[0]!.id;
    await h.db
      .execute(sql`insert into translations (message_id, target_lang, author_id, source_hash, source_lang, text, created_at)
      values ('m1', 'Italian', ${id}, 'h', 'Spanish', 'Ciao', now())`);
    await h.db.execute(sql`insert into translation_requests (identity_id, at) values (${id}, now())`);
    await runMigrations(h.db);
  }, 30_000);

  afterAll(async () => {
    // beforeAll may stop before opening these: the guards keep its error the one the run shows.
    await (h as DbHandle | undefined)?.close();
    const server = admin as DbHandle | undefined;
    if (server) {
      await server.db.execute(sql.raw(`drop database if exists ${NAME} with (force)`));
      await server.close();
    }
    const folder = dir as string | undefined;
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
  }, 30_000);

  it("keeps every month of spending as the translations' one, to the millionth of a dollar, with its alerts", async () => {
    expect(
      await rows(
        h,
        sql`select month::text, feature, input_tokens::text, output_tokens::text, cost_usd::text,
          warned_at = timestamptz '2026-11-20 10:00:00+00' as warned,
          exhausted_at = timestamptz '2026-11-28 18:30:00+00' as exhausted from ai_usage order by month`,
      ),
    ).toEqual([
      {
        month: '2026-10-01',
        feature: 'translate',
        input_tokens: '1200000',
        output_tokens: '150000',
        cost_usd: '0.195000',
        warned: null,
        exhausted: null,
      },
      {
        month: '2026-11-01',
        feature: 'translate',
        input_tokens: '91000000',
        output_tokens: '11000000',
        cost_usd: '14.450123',
        warned: true,
        exhausted: true,
      },
      {
        month: '2026-12-01',
        feature: 'translate',
        input_tokens: '300000',
        output_tokens: '40000',
        cost_usd: '0.050001',
        warned: null,
        exhausted: null,
      },
    ]);
  });

  it('keys the spending by month and feature: another feature gets its own row, a second one of a feature does not', async () => {
    expect(
      await rows(
        h,
        sql`select conname, pg_get_constraintdef(oid) as def from pg_constraint
          where conrelid = 'ai_usage'::regclass and contype in ('p', 'c') order by conname`,
      ),
    ).toEqual([
      {
        conname: 'ai_usage_feature',
        def: "CHECK ((feature = ANY (ARRAY['translate'::text, 'writing'::text])))",
      },
      { conname: 'ai_usage_month_feature_pk', def: 'PRIMARY KEY (month, feature)' },
    ]);
    // The default 'translate' only served the rows of before: a writer must name its feature.
    expect(
      await rows(
        h,
        sql`select column_default from information_schema.columns
          where table_name = 'ai_usage' and column_name = 'feature'`,
      ),
    ).toEqual([{ column_default: null }]);
    await h.db.execute(
      sql`insert into ai_usage (month, feature, cost_usd) values ('2026-12-01', 'writing', 0.01)`,
    );
    expect(
      await rejection(h, sql`insert into ai_usage (month, feature) values ('2026-12-01', 'translate')`),
    ).toMatchObject({ code: '23505', constraint: 'ai_usage_month_feature_pk' });
    expect(
      await rejection(h, sql`insert into ai_usage (month, feature) values ('2026-12-01', 'other')`),
    ).toMatchObject({ code: '23514', constraint: 'ai_usage_feature' });
  });

  it('adds ai_settings and ai_calls with their checks and the indexes of the dashboard', async () => {
    await h.db.execute(
      sql`insert into ai_settings (feature, model) values ('translate', 'claude-sonnet-5-5')`,
    );
    expect(await rejection(h, sql`insert into ai_settings (feature) values ('other')`)).toMatchObject({
      code: '23514',
      constraint: 'ai_settings_feature',
    });
    await h.db.execute(
      sql`insert into ai_calls (at, feature, model, effort, outcome) values (now(), 'translate', 'claude-haiku-5-5', 'low', 'ok')`,
    );
    expect(
      await rejection(
        h,
        sql`insert into ai_calls (at, feature, model, effort, outcome) values (now(), 'translate', 'm', 'low', 'nope')`,
      ),
    ).toMatchObject({ code: '23514', constraint: 'ai_calls_outcome' });
    expect(
      await rejection(
        h,
        sql`insert into ai_calls (at, feature, model, effort, outcome, identity_id)
          values (now(), 'translate', 'm', 'low', 'ok', gen_random_uuid())`,
      ),
    ).toMatchObject({ code: '23503', constraint: 'ai_calls_identity_id_identities_id_fk' });
    expect(
      await rows(h, sql`select cost_usd::text, details, duration_ms, identity_id from ai_calls`),
    ).toEqual([{ cost_usd: '0.000000', details: {}, duration_ms: null, identity_id: null }]);
    expect(
      (
        await rows(h, sql`select indexname from pg_indexes where tablename = 'ai_calls' order by indexname`)
      ).map((r) => r.indexname),
    ).toEqual(['ai_calls_at', 'ai_calls_feature_at', 'ai_calls_identity', 'ai_calls_pkey']);
  });

  it('lets an identity with calls be deleted: its calls stay, without it', async () => {
    const id = (await h.db.execute<{ id: string }>(sql`insert into identities default values returning id`))
      .rows[0]!.id;
    await h.db.execute(
      sql`insert into ai_calls (at, feature, model, effort, outcome, identity_id, details)
        values (now(), 'translate', 'claude-haiku-5-5', 'low', 'ok', ${id}, '{"marker": true}')`,
    );
    await h.db.execute(sql`delete from identities where id = ${id}`);
    expect(await rows(h, sql`select identity_id from ai_calls where details @> '{"marker": true}'`)).toEqual([
      { identity_id: null },
    ]);
  });

  it('leaves the translations and their requests as they were', async () => {
    expect(await rows(h, sql`select message_id, text from translations`)).toEqual([
      { message_id: 'm1', text: 'Ciao' },
    ]);
    expect(await rows(h, sql`select count(*)::int as n from translation_requests`)).toEqual([{ n: 1 }]);
  });

  it('adds the next translation of the month to its migrated row', async () => {
    const { month: row } = await new AiLedger(h.db).record({
      at: new Date('2026-12-04T10:00:00Z'),
      feature: 'translate',
      model: 'claude-haiku-5-5',
      effort: 'low',
      identityId: null,
      outcome: 'ok',
      usage: { ...usage(0.000123), inputTokens: 1000, outputTokens: 100 },
      durationMs: null,
      details: {},
    });
    expect(row).toMatchObject({
      month: '2026-12-01',
      feature: 'translate',
      inputTokens: 301000,
      outputTokens: 40100,
      costUsd: 0.050124,
    });
  });
});
