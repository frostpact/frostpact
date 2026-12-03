import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type DbHandle } from '../../../src/core/db/client.ts';
import { testDatabaseUrl } from '../helpers/db.ts';

const NAME = 'frostpact_migration_test';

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

const A = '100000000000000001'; // member, also approver and actor
const B = '100000000000000002'; // member
const C = '100000000000000003'; // Admin: no members row, only in audit_log and events
const D = '100000000000000004'; // only in translation_requests and translations

describe('migration 0012: identities', () => {
  let admin: DbHandle;
  let h: DbHandle;
  let dir: string;

  beforeAll(async () => {
    admin = createDb(testDatabaseUrl());
    await admin.db.execute(sql.raw(`drop database if exists ${NAME}`));
    await admin.db.execute(sql.raw(`create database ${NAME}`));
    h = createDb(urlFor(NAME));
    dir = migrationsUpTo('0011_audit_alliance');
    await runMigrations(h.db, dir);
    await h.db.execute(
      sql`insert into alliances (tag, name, kind, kid) values ('ELM', 'ELM alliance', 'main', 5678)`,
    );
    await h.db.execute(sql`insert into members (discord_user_id, alliance_id, rank, status, approved_by)
        values (${A}, 1, 'R5', 'approved', ${A}), (${B}, 1, 'R1', 'approved', ${A})`);
    await h.db
      .execute(sql`insert into player_accounts (fid, discord_user_id, kind, nickname, data_source, giftcodes_enabled)
        values ('411', ${A}, 'main', 'Alpha', 'manual', true), ('412', ${B}, 'main', 'Beta', 'manual', true),
               ('413', ${B}, 'farm', 'Beta2', 'manual', false)`);
    await h.db
      .execute(sql`insert into events (alliance_id, name, recurrence_kind, anchor_at, duration_minutes, reminder_offsets_min,
                          mention_role, channel_id, created_by)
        values (1, 'Bear', 'once', now(), 30, '{}', false, 'c1', ${C})`);
    await h.db.execute(
      sql`insert into event_occurrences (event_id, starts_at, status) values (1, now(), 'posted')`,
    );
    await h.db.execute(
      sql`insert into event_rsvps (occurrence_id, discord_user_id, option) values (1, ${B}, 'Yes')`,
    );
    await h.db
      .execute(sql`insert into event_attendance (occurrence_id, discord_user_id, present, marked_by, marked_at)
        values (1, ${B}, true, ${A}, now())`);
    await h.db
      .execute(sql`insert into tickets (type, author_id, channel_id, status, claimed_by, closed_by, closed_at, form_data,
                           last_activity_at, created_at)
        values ('support', ${B}, 'tc1', 'closed', ${A}, 'system', now(), '{}', now(), now()),
               ('support', ${B}, 'tc2', 'open', null, null, null, '{}', now(), now())`);
    await h.db
      .execute(sql`insert into gift_codes (code, source, added_by, first_seen_at) values ('AUTO1', 'auto', null, now()),
                                                                           ('MAN1', 'manual', ${A}, now())`);
    await h.db.execute(sql`insert into translation_requests (user_id, at) values (${D}, now())`);
    await h.db
      .execute(sql`insert into translations (message_id, target_lang, author_id, source_hash, source_lang, text, created_at)
        values ('m1', 'it', ${D}, 'h', 'en', 'ciao', now())`);
    await h.db.execute(sql`insert into donations_panel (id, updated_by) values (1, ${A})`);
    await h.db
      .execute(sql`insert into audit_log (actor_id, action, target) values (${C}, 'event.create', 'Bear'),
                                                            ('system', 'giftcode.pause', 'gift code queue')`);
    await runMigrations(h.db);
  }, 30_000);

  afterAll(async () => {
    // beforeAll may stop before opening these: the guards keep its error the one the run shows.
    // The cleanup gets the time of the setup: in a full run, dropping the database once took more than 10 seconds.
    await (h as DbHandle | undefined)?.close();
    const server = admin as DbHandle | undefined;
    if (server) {
      await server.db.execute(sql.raw(`drop database if exists ${NAME}`));
      await server.close();
    }
    const folder = dir as string | undefined;
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
  }, 30_000);

  it('creates one identity per Discord id found, and none for system', async () => {
    const rows = await h.db.execute<{ d: string }>(
      sql`select discord_user_id as d from identities order by 1`,
    );
    expect(rows.rows.map((r) => r.d)).toEqual([A, B, C, D]);
  });

  it('moves every person column to the identity of the same Discord id', async () => {
    const q = async (text: string) =>
      (await h.db.execute<{ d: string | null }>(sql.raw(text))).rows.map((r) => r.d);
    /** The Discord id behind `col` of each row of `table`, sorted by `order` (an SQL expression on `t` or `i`). */
    const via = (col: string, table: string, order = `t.${col}`) =>
      `select i.discord_user_id as d from ${table} t left join identities i on i.id = t.${col} order by ${order}`;
    expect(await q(via('identity_id', 'members', 'i.discord_user_id'))).toEqual([A, B]);
    expect(await q(via('approved_by', 'members', 't.identity_id'))).toEqual([A, A]);
    expect(await q(via('identity_id', 'player_accounts', 't.fid'))).toEqual([A, B, B]);
    expect(await q(via('created_by', 'events', 't.id'))).toEqual([C]);
    expect(await q(via('identity_id', 'event_rsvps'))).toEqual([B]);
    expect(await q(via('marked_by', 'event_attendance', 't.identity_id'))).toEqual([A]);
    expect(await q(via('claimed_by', 'tickets', 't.id'))).toEqual([A, null]);
    expect(await q(via('closed_by', 'tickets', 't.id'))).toEqual([null, null]);
    expect(await q(via('added_by', 'gift_codes', 't.code'))).toEqual([null, A]);
    expect(await q(via('identity_id', 'translation_requests'))).toEqual([D]);
    expect(await q(via('author_id', 'translations', 't.message_id'))).toEqual([D]);
    expect(await q(via('updated_by', 'donations_panel', 't.id'))).toEqual([A]);
    expect(await q(via('actor_id', 'audit_log', 't.id'))).toEqual([C, null]);
  });

  it('keeps the closed ticket recognisable as closed by the bot', async () => {
    const r = await h.db.execute<{ n: number }>(
      sql`select count(*)::int as n from tickets where closed_at is not null and closed_by is null`,
    );
    expect(r.rows[0]?.n).toBe(1);
  });

  it('keeps the constraints: one main account per member, one open ticket per type, cascades', async () => {
    const [main] = (
      await h.db.execute<{ id: string }>(sql`select identity_id as id from members order by 1 limit 1`)
    ).rows;
    await expect(
      h.db.execute(sql`insert into player_accounts (fid, identity_id, kind, nickname, data_source)
                       values ('499', ${main!.id}, 'main', 'Dup', 'manual')`),
    ).rejects.toThrow();
    const names = (
      await h.db.execute<{ n: string }>(
        sql`select indexname as n from pg_indexes where schemaname = 'public'`,
      )
    ).rows.map((r) => r.n);
    for (const n of [
      'player_accounts_one_main',
      'player_accounts_owner',
      'event_attendance_member',
      'tickets_one_open_per_type',
      'suggestions_author_created',
      'suggestion_votes_user',
      'translations_author',
      'translation_requests_user_at',
      'identities_discord_user_id_unique',
    ]) {
      expect(names).toContain(n);
    }
    await h.db.execute(sql`delete from members`);
    const left = await h.db.execute<{ n: number }>(sql`select count(*)::int as n from player_accounts`);
    expect(left.rows[0]?.n).toBe(0);
  });
});
