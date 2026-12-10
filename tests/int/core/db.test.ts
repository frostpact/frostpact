import { readFileSync } from 'node:fs';
import { eq, sql, TransactionRollbackError } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { isUniqueViolation } from '../../../src/core/db/errors.ts';
import {
  aiUsage,
  alliances,
  auditLog,
  eventAttendance,
  eventOccurrences,
  eventRsvps,
  events,
  giftCodeRedemptions,
  giftCodes,
  interactionSessions,
  jobs,
  managedObjects,
  members,
  playerAccounts,
  suggestions,
  suggestionVotes,
  tickets,
  translations,
} from '../../../src/core/db/schema.ts';
import { createDb, migrateDatabase, pingDb } from '../../../src/core/db/client.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, testDatabaseUrl, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

describe('schema', () => {
  it('creates the indexes of the web panel (migration 0009)', async () => {
    const res = await db.execute<{ indexname: string; indexdef: string }>(
      sql`select indexname, indexdef from pg_indexes where schemaname = 'public' and indexname in
        ('web_sessions_subject', 'web_sessions_expiry', 'audit_log_at', 'audit_log_target_at',
         'gift_code_redemptions_success_at') order by indexname`,
    );
    expect(res.rows.map((r) => r.indexname)).toEqual([
      'audit_log_at',
      'audit_log_target_at',
      'gift_code_redemptions_success_at',
      'web_sessions_expiry',
      'web_sessions_subject',
    ]);
    expect(res.rows.find((r) => r.indexname === 'audit_log_at')?.indexdef).toContain('(at DESC, id DESC)');
    expect(res.rows.find((r) => r.indexname === 'gift_code_redemptions_success_at')?.indexdef).toContain(
      "WHERE (status = 'success'::text)",
    );
  });

  it('creates the indexes of the references to bridge_messages (migration 0018)', async () => {
    // Without them, every message deleted with its channel read the whole table.
    const res = await db.execute<{ indexname: string; indexdef: string }>(
      sql`select indexname, indexdef from pg_indexes where schemaname = 'public' and indexname in
        ('bridge_messages_reply_to', 'media_cache_message', 'portal_uploads_message') order by indexname`,
    );
    expect(res.rows.map((r) => [r.indexname, r.indexdef.replace(/^.* USING btree /, '')])).toEqual([
      ['bridge_messages_reply_to', '(reply_to_id)'],
      ['media_cache_message', '(bridge_message_id)'],
      ['portal_uploads_message', '(message_id)'],
    ]);
  });

  it('marks the forwarded messages of the chat (migration 0019)', async () => {
    const res = await db.execute<{ column_default: string; is_nullable: string; data_type: string }>(
      sql`select column_default, is_nullable, data_type from information_schema.columns
          where table_name = 'bridge_messages' and column_name = 'forwarded'`,
    );
    expect(res.rows).toEqual([{ column_default: 'false', is_nullable: 'NO', data_type: 'boolean' }]);
  });

  it('creates the tables of phases 1, 2 and 3', async () => {
    const res = await db.execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname = 'public' order by tablename`,
    );
    expect(res.rows.map((r) => r.tablename)).toEqual([
      'ai_calls',
      'ai_settings',
      'ai_usage',
      'alliances',
      'audit_log',
      'bridge_messages',
      'calendar_tokens',
      'credit_balance',
      'credit_spends',
      'donations',
      'donations_panel',
      'event_attendance',
      'event_occurrences',
      'event_rsvps',
      'events',
      'forum_posts',
      'gift_code_queue',
      'gift_code_redemptions',
      'gift_codes',
      'identities',
      'identity_link_requests',
      'interaction_sessions',
      'jobs',
      'login_links',
      'managed_objects',
      'media_cache',
      'members',
      'player_accounts',
      'portal_channel_mutes',
      'portal_channels',
      'portal_follows',
      'portal_notifications',
      'portal_prefs',
      'portal_reads',
      'portal_silences',
      'portal_uploads',
      'push_subscriptions',
      'suggestion_votes',
      'suggestions',
      'temp_channels',
      'ticket_participants',
      'tickets',
      'translation_replies',
      'translation_requests',
      'translations',
      'web_sessions',
      'writing_drafts',
    ]);
  });

  it('treats a null alliance_id as a value in the managed_objects key', async () => {
    await db
      .insert(managedObjects)
      .values({ kind: 'channel', key: 'welcome', allianceId: null, discordId: '1' });
    await expect(
      db.insert(managedObjects).values({ kind: 'channel', key: 'welcome', allianceId: null, discordId: '2' }),
    ).rejects.toThrow();
  });

  it('allows only one pending job per dedupe key', async () => {
    const runAt = new Date();
    await db.insert(jobs).values({ type: 'x', runAt, dedupeKey: 'k' });
    await expect(db.insert(jobs).values({ type: 'x', runAt, dedupeKey: 'k' })).rejects.toThrow();
    await db.update(jobs).set({ doneAt: new Date() });
    await db.insert(jobs).values({ type: 'x', runAt, dedupeKey: 'k' });
    expect(await db.select().from(jobs)).toHaveLength(2);
  });

  async function seedMember(userId: string): Promise<void> {
    const [alliance] = await db
      .insert(alliances)
      .values({ tag: 'ELM', name: 'ELM', kind: 'main', kid: 1234 })
      .onConflictDoNothing()
      .returning();
    const allianceId = alliance?.id ?? (await db.select().from(alliances))[0]?.id;
    if (allianceId === undefined) throw new Error('no alliance');
    await db.insert(members).values({ identityId: testIdentity(userId), allianceId, status: 'pending' });
  }

  const account = (fid: string, kind: 'main' | 'farm', name = 'u1') => ({
    fid,
    identityId: testIdentity(name),
    kind,
    nickname: `N${fid}`,
    dataSource: 'manual' as const,
  });

  it('allows only one main account per user', async () => {
    await seedMember('u1');
    await db.insert(playerAccounts).values(account('100000001', 'main'));
    await expect(db.insert(playerAccounts).values(account('100000002', 'main'))).rejects.toThrow();
    await db.insert(playerAccounts).values(account('100000002', 'farm'));
  });

  it('deletes the accounts together with the member', async () => {
    await seedMember('u1');
    await db.insert(playerAccounts).values([account('100000001', 'main'), account('100000002', 'farm')]);
    await db.delete(members);
    expect(await db.select().from(playerAccounts)).toEqual([]);
  });

  it('recognises a unique violation through the Drizzle error', async () => {
    await seedMember('u1');
    await seedMember('u2');
    await db.insert(playerAccounts).values(account('100000001', 'main'));
    const err = await db
      .insert(playerAccounts)
      .values(account('100000001', 'farm', 'u2'))
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(isUniqueViolation(err)).toBe(true);
  });

  it('keeps one occurrence per start and one answer per user, and deletes them with the event', async () => {
    const startsAt = new Date('2026-12-01T12:00:00Z');
    const [event] = await db
      .insert(events)
      .values({
        name: 'Bear Trap 1',
        recurrenceKind: 'every_n_days',
        anchorAt: startsAt,
        intervalDays: 2,
        durationMinutes: 30,
        reminderOffsetsMin: [30, 10, 0],
        mentionRole: true,
        rsvpOptions: ['Yes', 'No', 'Maybe'],
        channelId: 'c1',
        createdBy: testIdentity('u1'),
      })
      .returning();
    if (!event) throw new Error('no event');
    expect(event).toMatchObject({
      emoji: '📅',
      postAheadHours: 24,
      status: 'active',
      weekdays: null,
      reminderOffsetsMin: [30, 10, 0],
    });
    const [occurrence] = await db
      .insert(eventOccurrences)
      .values({ eventId: event.id, startsAt })
      .returning();
    if (!occurrence) throw new Error('no occurrence');
    expect(occurrence).toMatchObject({ status: 'scheduled', messageId: null, reminderMessageIds: [] });
    await expect(db.insert(eventOccurrences).values({ eventId: event.id, startsAt })).rejects.toThrow();
    await db
      .insert(eventRsvps)
      .values({ occurrenceId: occurrence.id, identityId: testIdentity('u2'), option: 'Yes' });
    await expect(
      db
        .insert(eventRsvps)
        .values({ occurrenceId: occurrence.id, identityId: testIdentity('u2'), option: 'No' }),
    ).rejects.toThrow();
    await db.delete(events).where(eq(events.id, event.id));
    expect(await db.select().from(eventOccurrences)).toEqual([]);
    expect(await db.select().from(eventRsvps)).toEqual([]);
  });

  it('keeps one staff mark per member and occurrence, deleted with either (migration 0010)', async () => {
    await seedMember('u1');
    const [event] = await db
      .insert(events)
      .values({
        name: 'Bear Trap 1',
        recurrenceKind: 'once',
        anchorAt: new Date('2026-12-01T12:00:00Z'),
        durationMinutes: 30,
        reminderOffsetsMin: [],
        mentionRole: false,
        channelId: 'c1',
        createdBy: testIdentity('u9'),
      })
      .returning();
    if (!event) throw new Error('no event');
    const [a, b] = await db
      .insert(eventOccurrences)
      .values([
        { eventId: event.id, startsAt: new Date('2026-12-01T12:00:00Z') },
        { eventId: event.id, startsAt: new Date('2026-12-02T12:00:00Z') },
      ])
      .returning();
    if (!a || !b) throw new Error('no occurrences');
    expect([a.rsvpOptions, b.rsvpOptions]).toEqual([null, null]);
    const mark = {
      identityId: testIdentity('u1'),
      present: true,
      markedBy: testIdentity('u9'),
      markedAt: new Date(),
    };
    await db.insert(eventAttendance).values([
      { occurrenceId: a.id, ...mark },
      { occurrenceId: b.id, ...mark },
    ]);
    await expect(db.insert(eventAttendance).values({ occurrenceId: a.id, ...mark })).rejects.toThrow();
    // A mark is about a registered member.
    await expect(
      db.insert(eventAttendance).values({ occurrenceId: a.id, ...mark, identityId: testIdentity('nobody') }),
    ).rejects.toThrow();
    const index = await db.execute<{ indexdef: string }>(
      sql`select indexdef from pg_indexes where indexname = 'event_attendance_member'`,
    );
    expect(index.rows[0]?.indexdef).toContain('(identity_id)');
    await db.delete(eventOccurrences).where(eq(eventOccurrences.id, a.id));
    expect((await db.select().from(eventAttendance)).map((m) => m.occurrenceId)).toEqual([b.id]);
    await db.delete(members);
    expect(await db.select().from(eventAttendance)).toEqual([]);
  });

  it('gives the occurrences already announced the answers of their event (backfill of migration 0010)', async () => {
    const backfill = readFileSync('drizzle/0010_event_attendance.sql', 'utf8')
      .split('--> statement-breakpoint')
      .at(-1);
    expect(backfill).toMatch(/^\s*-- .*\nUPDATE "event_occurrences" SET "rsvp_options"/);
    const base = {
      recurrenceKind: 'every_n_days' as const,
      intervalDays: 1,
      anchorAt: new Date('2026-12-01T12:00:00Z'),
      durationMinutes: 30,
      reminderOffsetsMin: [],
      mentionRole: false,
      channelId: 'c1',
      createdBy: testIdentity('u9'),
    };
    const [legion, info] = await db
      .insert(events)
      .values([
        { ...base, name: 'Foundry', rsvpOptions: ['Legion 1', 'Legion 2', 'Unavailable'] },
        { ...base, name: 'Info', rsvpOptions: null },
      ])
      .returning();
    if (!legion || !info) throw new Error('no events');
    const day = (n: number) => new Date(`2026-12-0${n}T12:00:00Z`);
    const rows = await db
      .insert(eventOccurrences)
      .values([
        { eventId: legion.id, startsAt: day(1), status: 'done', messageId: 'm1' },
        { eventId: legion.id, startsAt: day(2), status: 'posted', messageId: 'm2' },
        { eventId: legion.id, startsAt: day(3), status: 'scheduled' },
        { eventId: legion.id, startsAt: day(4), status: 'skipped' },
        { eventId: info.id, startsAt: day(1), status: 'posted', messageId: 'm5' },
      ])
      .returning();
    await db.execute(sql.raw(backfill ?? ''));
    const after = await db.select().from(eventOccurrences);
    const options = (id: number | undefined) => after.find((o) => o.id === id)?.rsvpOptions;
    expect(rows.map((r) => options(r.id))).toEqual([
      ['Legion 1', 'Legion 2', 'Unavailable'],
      ['Legion 1', 'Legion 2', 'Unavailable'],
      null,
      null,
      [],
    ]);
  });

  it('adds the alliance to the log without touching the rows already there (migration 0011)', async () => {
    const statements = readFileSync('drizzle/0011_audit_alliance.sql', 'utf8').split(
      '--> statement-breakpoint',
    );
    // A nullable column, its foreign key and the index of Activity: no default, no backfill, no NOT NULL.
    expect(statements.map((st) => st.trim().split(' ').slice(0, 2).join(' '))).toEqual([
      'ALTER TABLE',
      'ALTER TABLE',
      'CREATE INDEX',
    ]);
    expect(statements.join('')).not.toMatch(/NOT NULL|DEFAULT/);
    const [elm] = await db
      .insert(alliances)
      .values({ tag: 'ELM', name: 'ELM', kind: 'main', kid: 1 })
      .returning();
    if (!elm) throw new Error('no alliance');
    await db.insert(auditLog).values([
      { actorId: testIdentity('u1'), action: 'member.rank', target: '<@7>' },
      { actorId: null, action: 'member.left', target: '<@8>' },
    ]);
    // The migration again on the log of before (DDL is transactional in Postgres: the rollback leaves the schema).
    let seen: { rows: unknown[]; index: string | undefined; refused: boolean } | null = null;
    await db
      .transaction(async (tx) => {
        await tx.execute(sql`alter table audit_log drop column alliance_id`);
        for (const statement of statements) await tx.execute(sql.raw(statement));
        const rows = (await tx.execute(sql`select action, alliance_id from audit_log order by id`)).rows;
        const index = (
          await tx.execute<{ indexdef: string }>(
            sql`select indexdef from pg_indexes where indexname = 'audit_log_alliance_at'`,
          )
        ).rows[0]?.indexdef;
        await tx.execute(sql`savepoint fk`);
        const refused = await tx
          .execute(sql`update audit_log set alliance_id = ${elm.id + 1}`)
          .then(() => false)
          .catch(() => true);
        await tx.execute(sql`rollback to savepoint fk`);
        seen = { rows, index, refused };
        tx.rollback();
      })
      .catch((err: unknown) => {
        if (!(err instanceof TransactionRollbackError)) throw err;
      });
    expect(seen).toEqual({
      rows: [
        { action: 'member.rank', alliance_id: null },
        { action: 'member.left', alliance_id: null },
      ],
      index: expect.stringContaining('(alliance_id, at DESC, id DESC)'),
      refused: true,
    });
  });

  it('gives each interaction session a random uuid', async () => {
    const expiresAt = new Date('2026-12-01T12:00:00Z');
    const rows = await db
      .insert(interactionSessions)
      .values([
        { discordUserId: 'u1', kind: 'k', expiresAt },
        { discordUserId: 'u1', kind: 'k', expiresAt },
      ])
      .returning();
    expect(rows.map((r) => r.id)).toEqual([
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      expect.stringMatching(/^[0-9a-f-]{36}$/),
    ]);
    expect(rows[0]?.id).not.toBe(rows[1]?.id);
    expect(rows[0]?.data).toEqual({});
  });

  it('keeps one ticket per type and author until it is closed', async () => {
    const at = new Date('2026-12-01T12:00:00Z');
    const ticket = (channelId: string, type: 'support' | 'report' = 'support') => ({
      type,
      authorId: testIdentity('u1'),
      channelId,
      cardMessageId: `m-${channelId}`,
      formData: { type, topic: 't', description: 'd' },
      lastActivityAt: at,
      createdAt: at,
    });
    const [first] = await db.insert(tickets).values(ticket('c1')).returning();
    expect(first).toMatchObject({ id: 1, status: 'open', claimedBy: null, allianceId: null });
    await expect(db.insert(tickets).values(ticket('c2'))).rejects.toThrow();
    await db.insert(tickets).values(ticket('c3', 'report'));
    await db.update(tickets).set({ status: 'closing' }).where(eq(tickets.id, 1));
    await expect(db.insert(tickets).values(ticket('c4'))).rejects.toThrow();
    await db.update(tickets).set({ status: 'closed' }).where(eq(tickets.id, 1));
    const [again] = await db.insert(tickets).values(ticket('c5')).returning();
    expect(again?.id).toBe(5);
    // A channel belongs to one ticket only.
    await expect(
      db.insert(tickets).values({ ...ticket('c5', 'report'), authorId: testIdentity('u2') }),
    ).rejects.toThrow();
  });

  it('keeps one vote of +1 or -1 per user and suggestion, deleted with the suggestion', async () => {
    const suggestion = (threadId: string) => ({
      authorId: testIdentity('u1'),
      anonymous: false,
      title: 'More bear traps',
      body: 'Twice a day',
      authorName: 'Frosty',
      threadId,
      createdAt: new Date('2026-12-01T12:00:00Z'),
    });
    const [first] = await db.insert(suggestions).values(suggestion('t1')).returning();
    expect(first).toMatchObject({ id: 1, status: 'open', statusReason: null, allianceId: null });
    // A forum post belongs to one suggestion only.
    await expect(db.insert(suggestions).values(suggestion('t1'))).rejects.toThrow();
    await db.insert(suggestionVotes).values({ suggestionId: 1, identityId: testIdentity('u2'), value: 1 });
    await expect(
      db.insert(suggestionVotes).values({ suggestionId: 1, identityId: testIdentity('u2'), value: -1 }),
    ).rejects.toThrow();
    await expect(
      db.insert(suggestionVotes).values({ suggestionId: 1, identityId: testIdentity('u3'), value: 2 }),
    ).rejects.toThrow();
    await db.delete(suggestions).where(eq(suggestions.id, 1));
    expect(await db.select().from(suggestionVotes)).toEqual([]);
  });

  it('starts new accounts with gift codes off and deletes their redemptions with them', async () => {
    await seedMember('u1');
    await db.insert(playerAccounts).values([account('100000001', 'main'), account('100000002', 'farm')]);
    expect((await db.select().from(playerAccounts)).map((a) => a.giftcodesEnabled)).toEqual([false, false]);
    const firstSeenAt = new Date('2026-12-01T10:00:00Z');
    const [code] = await db
      .insert(giftCodes)
      .values({ code: 'ELM2026', source: 'manual', firstSeenAt })
      .returning();
    expect(code).toMatchObject({ status: 'validating', attempts: 0, addedBy: null, progressMessageId: null });
    const row = (fid: string) => ({ code: 'ELM2026', fid, updatedAt: firstSeenAt });
    await db.insert(giftCodeRedemptions).values([row('100000001'), row('100000002')]);
    // One row per code and account.
    await expect(db.insert(giftCodeRedemptions).values(row('100000001'))).rejects.toThrow();
    // Removing a farm (or moving its Player ID to another user) deletes its redemptions.
    await db.delete(playerAccounts).where(eq(playerAccounts.fid, '100000002'));
    expect((await db.select().from(giftCodeRedemptions)).map((r) => [r.fid, r.status, r.attempts])).toEqual([
      ['100000001', 'pending', 0],
    ]);
    await db.delete(giftCodes);
    expect(await db.select().from(giftCodeRedemptions)).toEqual([]);
  });

  it('keeps one translation per message and language, and the cost of a month to the millionth of a dollar', async () => {
    const createdAt = new Date('2026-12-01T10:00:00Z');
    const row = {
      messageId: 'm1',
      authorId: testIdentity('u1'),
      sourceHash: 'h',
      sourceLang: 'Spanish',
      text: 'Ciao',
      createdAt,
    };
    await db.insert(translations).values([
      { ...row, targetLang: 'Italian' },
      { ...row, targetLang: 'German' },
    ]);
    await expect(db.insert(translations).values({ ...row, targetLang: 'Italian' })).rejects.toThrow();
    expect((await db.select().from(translations)).map((t) => t.alreadyInTarget)).toEqual([false, false]);
    await db.insert(aiUsage).values({
      month: '2026-12-01',
      feature: 'translate',
      inputTokens: 900,
      outputTokens: 60,
      costUsd: 0.00012,
    });
    expect(await db.select().from(aiUsage)).toEqual([
      {
        month: '2026-12-01',
        feature: 'translate',
        inputTokens: 900,
        outputTokens: 60,
        costUsd: 0.00012,
        warnedAt: null,
        exhaustedAt: null,
      },
    ]);
  });
});

describe('pingDb against the database', () => {
  it('answers true while the database answers', async () => {
    expect(await pingDb(handle.pool)).toBe(true);
  });

  // The mechanism pingDb relies on: pg gives up a query after its query_timeout, and the pool removes that connection,
  // so the next check gets a fresh one.
  it('gives up a query after its query_timeout, and the pool drops that connection and keeps working', async () => {
    const own = openTestDb();
    try {
      const started = Date.now();
      const slow: pg.QueryConfig & { query_timeout: number } = {
        text: 'select pg_sleep(2)',
        query_timeout: 200,
      };
      await expect(own.pool.query(slow)).rejects.toThrow('Query read timeout');
      expect(Date.now() - started).toBeLessThan(1500);
      expect(own.pool.totalCount).toBe(0);
      expect(await pingDb(own.pool, 1000)).toBe(true);
    } finally {
      await own.close();
    }
  });
});

describe('the limits of the pool', () => {
  it('ends a statement of the bot after its limit, and the pool goes on', async () => {
    const h = createDb(testDatabaseUrl(), { statementTimeoutMs: 200 });
    try {
      await expect(h.pool.query('select pg_sleep(1)')).rejects.toMatchObject({ code: '57014' });
      expect((await h.pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
    } finally {
      await h.close();
    }
  });

  it('gives the pool of the bot 30 seconds and no limit to a pool that asks for none', async () => {
    const app = createDb(testDatabaseUrl());
    const migrator = createDb(testDatabaseUrl(), { statementTimeoutMs: null });
    try {
      expect((await app.pool.query('show statement_timeout')).rows).toEqual([{ statement_timeout: '30s' }]);
      expect((await migrator.pool.query('show statement_timeout')).rows).toEqual([
        { statement_timeout: '0' },
      ]);
    } finally {
      await app.close();
      await migrator.close();
    }
  });

  it('migrates on a pool of its own and closes it', async () => {
    // The test database is already migrated: nothing to do, and the call returns.
    await expect(migrateDatabase(testDatabaseUrl())).resolves.toBeUndefined();
  });
});
