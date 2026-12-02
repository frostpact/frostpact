import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../../../src/core/db/schema.ts';
import { EventRepo } from '../../../src/modules/events/eventRepo.ts';
import type { NewEvent } from '../../../src/modules/events/types.ts';
import { AllianceRepo } from '../../../src/modules/structure/allianceRepo.ts';
import { openTestDb, testDatabaseUrl, truncateAll } from '../helpers/db.ts';
import { testIdentity } from '../../helpers/people.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const START = new Date('2026-12-01T18:00:00Z');
const input = (
  overrides: Partial<NewEvent> = {},
): NewEvent & { channelId: string; createdBy: IdentityId } => ({
  allianceId: null,
  presetKey: 'svs',
  name: 'State vs State',
  emoji: '⚔️',
  recurrence: { kind: 'every_n_days', intervalDays: 28 },
  startsAt: START,
  durationMinutes: 60,
  reminderOffsetsMin: [60, 30, 10, 0],
  postAheadHours: 24,
  mentionRole: true,
  rsvpOptions: ['Yes', 'No', 'Maybe'],
  channelId: 'events',
  createdBy: testIdentity('admin'),
  ...overrides,
});

describe('EventRepo', () => {
  it('stores every kind of recurrence', async () => {
    const repo = new EventRepo(db);
    const once = await repo.insertEvent(input({ recurrence: { kind: 'once' } }));
    const weekly = await repo.insertEvent(
      input({ recurrence: { kind: 'weekly', weekdays: [2, 4] }, rsvpOptions: [] }),
    );
    expect(await repo.getEvent(once.id)).toMatchObject({
      recurrence: { kind: 'once' },
      anchorAt: START,
      status: 'active',
      reminderOffsetsMin: [60, 30, 10, 0],
    });
    expect(await repo.getEvent(weekly.id)).toMatchObject({
      recurrence: { kind: 'weekly', weekdays: [2, 4] },
      rsvpOptions: [],
    });
    const updated = await repo.updateEvent(once.id, {
      recurrence: { kind: 'every_n_days', intervalDays: 2 },
      mentionRole: false,
    });
    expect(updated).toMatchObject({
      recurrence: { kind: 'every_n_days', intervalDays: 2 },
      mentionRole: false,
    });
  });

  it('lists all events, those of one alliance, or the state events', async () => {
    const repo = new EventRepo(db);
    const elm = await new AllianceRepo(db).create({ tag: 'ELM', name: 'ELM', kind: 'main', kid: 1 });
    const state = await repo.insertEvent(input());
    const own = await repo.insertEvent(input({ allianceId: elm.id, name: 'Bear Trap 1' }));
    expect((await repo.listEvents('all')).map((e) => e.id)).toEqual([state.id, own.id]);
    expect((await repo.listEvents(elm.id)).map((e) => e.id)).toEqual([own.id]);
    expect((await repo.listEvents(null)).map((e) => e.id)).toEqual([state.id]);
  });

  it('creates an occurrence once per start time', async () => {
    const repo = new EventRepo(db);
    const event = await repo.insertEvent(input());
    const first = await repo.upsertOccurrence(event.id, START);
    expect(first.status).toBe('scheduled');
    expect(await repo.upsertOccurrence(event.id, START, 'skipped')).toEqual(first);
    const later = await repo.upsertOccurrence(event.id, new Date('2026-12-29T18:00:00Z'), 'skipped');
    expect(later.status).toBe('skipped');
  });

  it('marks the announcement once with its answers, keeps the reminders, and closes the occurrence', async () => {
    const repo = new EventRepo(db);
    const event = await repo.insertEvent(input());
    const occurrence = await repo.upsertOccurrence(event.id, START);
    expect(occurrence.rsvpOptions).toBeNull();
    expect(await repo.markPosted(occurrence.id, 'm1', ['Yes', 'No'])).toBe(true);
    expect(await repo.markPosted(occurrence.id, 'm2', ['Maybe'])).toBe(false);
    expect(await repo.addReminder(occurrence.id, 'r1')).toBe(true);
    expect(await repo.addReminder(occurrence.id, 'r2')).toBe(true);
    expect(await repo.getOccurrence(occurrence.id)).toMatchObject({
      status: 'posted',
      messageId: 'm1',
      reminderMessageIds: ['r1', 'r2'],
      rsvpOptions: ['Yes', 'No'],
    });
    await repo.closeOccurrence(occurrence.id, 'done');
    expect(await repo.getOccurrence(occurrence.id)).toMatchObject({ status: 'done', reminderMessageIds: [] });
    expect(await repo.addReminder(occurrence.id, 'r3')).toBe(false);
    expect((await repo.getOccurrence(occurrence.id))?.reminderMessageIds).toEqual([]);
  });

  it('finds the upcoming occurrences and removes only those not announced yet', async () => {
    const repo = new EventRepo(db);
    const event = await repo.insertEvent(input());
    const posted = await repo.upsertOccurrence(event.id, START);
    await repo.markPosted(posted.id, 'm1', []);
    const later = await repo.upsertOccurrence(event.id, new Date('2026-12-29T18:00:00Z'));
    await repo.upsertOccurrence(event.id, new Date('2026-11-03T18:00:00Z'));
    const now = new Date('2026-11-30T00:00:00Z');
    expect((await repo.upcoming(event.id, now)).map((o) => o.id)).toEqual([posted.id, later.id]);
    await repo.deleteScheduled(event.id);
    expect((await repo.occurrences(event.id)).map((o) => o.status)).toEqual(['posted']);
  });

  it('keeps one answer per user and counts them', async () => {
    const repo = new EventRepo(db);
    const event = await repo.insertEvent(input());
    const occurrence = await repo.upsertOccurrence(event.id, START);
    await repo.saveAnswer(occurrence.id, testIdentity('a'), 'Yes', new Date('2026-11-30T10:00:00Z'));
    await repo.saveAnswer(occurrence.id, testIdentity('b'), 'Yes', new Date('2026-11-30T10:01:00Z'));
    await repo.saveAnswer(occurrence.id, testIdentity('a'), 'No', new Date('2026-11-30T10:02:00Z'));
    expect(await repo.counts(occurrence.id)).toEqual(
      new Map([
        ['Yes', 1],
        ['No', 1],
      ]),
    );
    expect(await repo.answers(occurrence.id)).toEqual([
      {
        identityId: testIdentity('b'),
        discordUserId: 'b',
        nickname: null,
        option: 'Yes',
        updatedAt: new Date('2026-11-30T10:01:00Z'),
      },
      {
        identityId: testIdentity('a'),
        discordUserId: 'a',
        nickname: null,
        option: 'No',
        updatedAt: new Date('2026-11-30T10:02:00Z'),
      },
    ]);
  });
});

describe('EventRepo.withEventLock on a small pool', () => {
  // Four connections, given up after 1 s. The work of an action takes connections of its own from the same pool, as the
  // edits, the pauses and the closing job do in production (a pool of 10).
  const small = new pg.Pool({ connectionString: testDatabaseUrl(), max: 4, connectionTimeoutMillis: 1_000 });
  const smallDb = drizzle({ client: small, schema });
  afterAll(() => small.end());

  const work = async (): Promise<void> => {
    await small.query('select pg_sleep(0.05)');
    await small.query('select 1');
  };
  const failures = (results: PromiseSettledResult<unknown>[]) =>
    results
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)));

  it('finishes more actions on different events than the pool has connections', async () => {
    const repo = new EventRepo(smallDb);
    let running = 0;
    let most = 0;
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) =>
        repo.withEventLock(990_100 + i, async () => {
          running += 1;
          most = Math.max(most, running);
          await work();
          running -= 1;
        }),
      ),
    );
    expect(failures(results)).toEqual([]);
    expect(most).toBe(3);
  });

  it('runs the actions on one event one at a time, without a connection for each one waiting', async () => {
    const repo = new EventRepo(smallDb);
    let running = 0;
    let most = 0;
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        repo.withEventLock(990_200, async () => {
          running += 1;
          most = Math.max(most, running);
          await work();
          running -= 1;
        }),
      ),
    );
    expect(failures(results)).toEqual([]);
    expect(most).toBe(1);
  });

  it('still keeps two repositories on one event one at a time (the database lock)', async () => {
    const first = new EventRepo(smallDb);
    const second = new EventRepo(smallDb);
    let running = 0;
    let most = 0;
    const action = (repo: EventRepo) =>
      repo.withEventLock(990_300, async () => {
        running += 1;
        most = Math.max(most, running);
        await work();
        running -= 1;
      });
    const results = await Promise.allSettled([action(first), action(second), action(first), action(second)]);
    expect(failures(results)).toEqual([]);
    expect(most).toBe(1);
  });
});
