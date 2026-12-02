import { eq, isNull, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { jobs } from '../../../src/core/db/schema.ts';
import { createLogger } from '../../../src/core/logger.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
const logger = pino({ level: 'silent' });
const t0 = new Date('2026-11-15T10:00:00Z');
const at = (ms: number) => new Date(t0.getTime() + ms);

afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

describe('Scheduler', () => {
  it('runs a due job once with its payload', async () => {
    const s = new Scheduler(db, logger);
    const seen: unknown[] = [];
    s.register('test.echo', async (payload) => {
      seen.push(payload);
    });
    await s.enqueue('test.echo', t0, { hello: 'world' });
    expect(await s.tick(t0)).toBe(1);
    expect(await s.tick(t0)).toBe(0);
    expect(seen).toEqual([{ hello: 'world' }]);
    const [row] = await db.select().from(jobs);
    expect(row?.doneAt).not.toBeNull();
    expect(row?.failed).toBe(false);
  });

  it('does not run jobs scheduled in the future', async () => {
    const s = new Scheduler(db, logger);
    s.register('test.later', async () => {});
    await s.enqueue('test.later', at(60_000));
    expect(await s.tick(t0)).toBe(0);
    expect(await s.tick(at(60_000))).toBe(1);
  });

  it('retries with backoff and reports a permanent failure', async () => {
    const failures: string[] = [];
    const s = new Scheduler(db, logger, {
      backoffMs: [1000, 2000],
      onPermanentFailure: async (job) => {
        failures.push(job.error);
      },
    });
    let calls = 0;
    s.register('test.fail', async () => {
      calls++;
      throw new Error('boom');
    });
    await s.enqueue('test.fail', t0, {}, { maxAttempts: 3 });
    await s.tick(t0);
    expect(await s.tick(at(999))).toBe(0);
    await s.tick(at(1000));
    await s.tick(at(3000));
    expect(calls).toBe(3);
    expect(failures).toEqual(['boom']);
    const [row] = await db.select().from(jobs);
    expect(row).toMatchObject({ attempts: 3, failed: true, lastError: 'boom' });
  });

  it('keeps a single pending job per dedupe key', async () => {
    const s = new Scheduler(db, logger);
    await s.enqueue('test.once', t0, {}, { dedupeKey: 'only-one' });
    await s.enqueue('test.once', t0, {}, { dedupeKey: 'only-one' });
    expect(await db.select().from(jobs)).toHaveLength(1);
  });

  it('reschedules recurring jobs after each run', async () => {
    const s = new Scheduler(db, logger);
    let runs = 0;
    s.registerRecurring('test.daily', 86_400_000, async () => {
      runs++;
    });
    await s.ensureRecurring(t0);
    await s.ensureRecurring(t0);
    expect(await db.select().from(jobs)).toHaveLength(1);
    await s.tick(t0);
    const pending = await db.select().from(jobs).where(isNull(jobs.doneAt));
    expect(runs).toBe(1);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.runAt.toISOString()).toBe('2026-11-16T10:00:00.000Z');
  });

  it('moves a pending job to another time, never one that is running or done', async () => {
    const s = new Scheduler(db, logger);
    const ran: string[] = [];
    s.register('test.close', async (payload) => {
      ran.push((payload as { id: string }).id);
    });
    await s.enqueue('test.close', at(60_000), { id: 'a' }, { dedupeKey: 'close:a' });
    expect(await s.reschedule('close:a', at(120_000))).toBe(true);
    expect(await s.tick(at(60_000))).toBe(0);
    expect(await s.tick(at(120_000))).toBe(1);
    expect(ran).toEqual(['a']);
    expect(await s.reschedule('close:a', at(180_000))).toBe(false);
    expect(await s.reschedule('close:none', at(180_000))).toBe(false);
    await s.enqueue('test.close', at(60_000), { id: 'b' }, { dedupeKey: 'close:b' });
    await db.update(jobs).set({ lockedAt: t0 }).where(isNull(jobs.doneAt));
    expect(await s.reschedule('close:b', at(240_000))).toBe(false);
    const [locked] = await db.select().from(jobs).where(isNull(jobs.doneAt));
    expect(locked?.runAt).toEqual(at(60_000));
  });

  it('deletes the pending jobs of something gone, never one that is running or done', async () => {
    const s = new Scheduler(db, logger);
    s.register('test.close', async () => {});
    for (const id of ['a', 'b', 'c', 'd']) {
      await s.enqueue('test.close', at(60_000), { id }, { dedupeKey: `close:${id}` });
    }
    await s.tick(at(0));
    await db.update(jobs).set({ lockedAt: t0 }).where(eq(jobs.dedupeKey, 'close:b'));
    expect(await s.cancel(['close:a', 'close:b', 'close:none'])).toBe(1);
    expect(await s.cancel([])).toBe(0);
    const left = await db.select({ key: jobs.dedupeKey }).from(jobs).where(isNull(jobs.doneAt));
    expect(left.map((j) => j.key).sort()).toEqual(['close:b', 'close:c', 'close:d']);
  });

  it('reclaims jobs whose lock is stale', async () => {
    const s = new Scheduler(db, logger, { lockTimeoutMs: 60_000 });
    let runs = 0;
    s.register('test.stale', async () => {
      runs++;
    });
    await db.insert(jobs).values({ type: 'test.stale', runAt: t0, lockedAt: t0 });
    expect(await s.tick(at(30_000))).toBe(0);
    expect(await s.tick(at(61_000))).toBe(1);
    expect(runs).toBe(1);
  });

  it('fails jobs that have no handler', async () => {
    const s = new Scheduler(db, logger);
    await s.enqueue('test.unknown', t0, {}, { maxAttempts: 1 });
    await s.tick(t0);
    const [row] = await db.select().from(jobs);
    expect(row?.failed).toBe(true);
    expect(row?.lastError).toMatch(/No handler/);
  });

  it('stops mid-batch on stop() and releases the remaining claimed jobs', async () => {
    const s = new Scheduler(db, logger);
    let runs = 0;
    s.register('test.batch', async () => {
      runs++;
      void s.stop();
    });
    for (let i = 0; i < 3; i++) await s.enqueue('test.batch', at(i));
    await s.tick(at(10));
    expect(runs).toBe(1);
    const pending = await db.select().from(jobs).where(isNull(jobs.doneAt));
    expect(pending).toHaveLength(2);
    expect(pending.every((r) => r.lockedAt === null)).toBe(true);
  });

  it('says it is stopping from the moment stop() is called, so a long job can end its run', async () => {
    const s = new Scheduler(db, logger);
    expect(s.stopping()).toBe(false);
    s.start();
    expect(s.stopping()).toBe(false);
    const stopped = s.stop();
    expect(s.stopping()).toBe(true);
    await stopped;
    expect(s.stopping()).toBe(true);
  });

  it('keeps the recurring chain alive when onPermanentFailure throws', async () => {
    const s = new Scheduler(db, logger, {
      onPermanentFailure: async () => {
        throw new Error('notify down');
      },
    });
    s.registerRecurring('test.rec', 60_000, async () => {
      throw new Error('boom');
    });
    await db.insert(jobs).values({ type: 'test.rec', runAt: t0, maxAttempts: 1, dedupeKey: 'test.rec' });
    await expect(s.tick(t0)).resolves.toBe(1);
    const rows = await db.select().from(jobs);
    expect(rows.filter((r) => r.failed)).toHaveLength(1);
    const pending = rows.filter((r) => r.doneAt === null);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.runAt.toISOString()).toBe('2026-11-15T10:01:00.000Z');
  });

  it('runs the jobs of one tick in the order they were due', async () => {
    const s = new Scheduler(db, logger);
    const seen: string[] = [];
    s.register('test.order', async (payload) => {
      seen.push((payload as { name: string }).name);
    });
    // Queued latest first: the run order must follow run_at, not the order of the rows.
    await s.enqueue('test.order', at(3000), { name: 'third' });
    await s.enqueue('test.order', at(2000), { name: 'second' });
    await s.enqueue('test.order', at(1000), { name: 'first' });
    expect(await s.tick(at(5000))).toBe(3);
    expect(seen).toEqual(['first', 'second', 'third']);
  });

  it('runs a job again when its handler asks, with the same payload and dedupe key', async () => {
    const s = new Scheduler(db, logger);
    const seen: unknown[] = [];
    s.register('test.queue', async (payload, job) => {
      seen.push(payload);
      // While the job runs, a second request with its dedupe key is dropped: the job itself goes on.
      await s.enqueue('test.queue', job.now, { other: true }, { dedupeKey: 'queue' });
      return seen.length < 3 ? { runAgainAt: at(seen.length * 1000) } : undefined;
    });
    await s.enqueue('test.queue', t0, { step: 1 }, { dedupeKey: 'queue', maxAttempts: 5 });
    expect(await s.tick(t0)).toBe(1);
    const pending = () => db.select().from(jobs).where(isNull(jobs.doneAt));
    expect(await pending()).toEqual([
      expect.objectContaining({
        type: 'test.queue',
        runAt: at(1000),
        payload: { step: 1 },
        dedupeKey: 'queue',
        maxAttempts: 5,
        attempts: 0,
      }),
    ]);
    expect(await s.tick(at(999))).toBe(0);
    expect(await s.tick(at(1000))).toBe(1);
    expect((await pending()).map((j) => j.runAt)).toEqual([at(2000)]);
    expect(await s.tick(at(2000))).toBe(1);
    // The third run returned nothing: no job is left.
    expect(await pending()).toEqual([]);
    expect(seen).toEqual([{ step: 1 }, { step: 1 }, { step: 1 }]);
  });

  it('writes the follow-up a recurring job leaves, and a follow-up can leave its own', async () => {
    const s = new Scheduler(db, logger);
    const seen: Date[] = [];
    s.registerRecurring('test.sync', 86_400_000, async (_payload, job) => {
      seen.push(job.now);
      // While this run is open, a row with the follow-up's key may still be pending: the run that is ending.
      return seen.length < 3
        ? { followUp: { runAt: new Date(job.now.getTime() + 60_000), dedupeKey: 'test.sync:more' } }
        : undefined;
    });
    await s.ensureRecurring(t0);
    const pending = async () =>
      (await db.select().from(jobs).where(isNull(jobs.doneAt)))
        .map((j) => ({ type: j.type, runAt: j.runAt, payload: j.payload, dedupeKey: j.dedupeKey }))
        .sort((a, b) => a.runAt.getTime() - b.runAt.getTime());
    const daily = { type: 'test.sync', runAt: at(86_400_000), payload: {}, dedupeKey: 'test.sync' };
    expect(await s.tick(t0)).toBe(1);
    expect(await pending()).toEqual([
      { type: 'test.sync', runAt: at(60_000), payload: {}, dedupeKey: 'test.sync:more' },
      daily,
    ]);
    expect(await s.tick(at(60_000))).toBe(1);
    expect(await pending()).toEqual([
      { type: 'test.sync', runAt: at(120_000), payload: {}, dedupeKey: 'test.sync:more' },
      daily,
    ]);
    expect(await s.tick(at(120_000))).toBe(1);
    // The third run left no follow-up: only the next daily run is left.
    expect(await pending()).toEqual([daily]);
    expect(seen).toEqual([t0, at(60_000), at(120_000)]);
  });

  it('writes the follow-up a one-shot job leaves, next to the run it asks again', async () => {
    const s = new Scheduler(db, logger);
    let runs = 0;
    s.register('test.step', async (_payload, job) => {
      runs++;
      if (runs > 1) return undefined;
      return {
        runAgainAt: at(1000),
        followUp: { runAt: new Date(job.now.getTime() + 5000), dedupeKey: 'test.step:next' },
      };
    });
    await s.enqueue('test.step', t0, { step: 1 }, { dedupeKey: 'step', maxAttempts: 5 });
    expect(await s.tick(t0)).toBe(1);
    const pending = await db.select().from(jobs).where(isNull(jobs.doneAt));
    expect(pending.sort((a, b) => a.runAt.getTime() - b.runAt.getTime())).toEqual([
      expect.objectContaining({
        type: 'test.step',
        runAt: at(1000),
        payload: { step: 1 },
        dedupeKey: 'step',
      }),
      expect.objectContaining({
        type: 'test.step',
        runAt: at(5000),
        payload: {},
        dedupeKey: 'test.step:next',
      }),
    ]);
    expect(pending[0]?.maxAttempts).toBe(5);
    expect(await s.tick(at(5000))).toBe(2);
    expect(runs).toBe(3);
    expect(await db.select().from(jobs).where(isNull(jobs.doneAt))).toEqual([]);
  });

  it('warns when a recurring job asks to run again early, and keeps its interval', async () => {
    const lines: string[] = [];
    const s = new Scheduler(db, createLogger('info', { write: (line: string) => void lines.push(line) }));
    s.registerRecurring('test.hourly', 3_600_000, async () => ({ runAgainAt: at(1000) }));
    await s.ensureRecurring(t0);
    expect(await s.tick(t0)).toBe(1);
    const pending = await db.select().from(jobs).where(isNull(jobs.doneAt));
    expect(pending.map((j) => j.runAt)).toEqual([at(3_600_000)]);
    expect(lines.map((line) => JSON.parse(line) as Record<string, unknown>)).toContainEqual(
      expect.objectContaining({
        level: 40,
        type: 'test.hourly',
        msg: 'a recurring job cannot run again early: it runs at its next interval',
      }),
    );
  });

  it('stores and reports a failed query without its parameters', async () => {
    const secret = 'secret-suggestion-body-91d2';
    const expected = 'Failed query: select $1::text as body, 1 / 0 as n: division by zero (code 22012)';
    const failures: string[] = [];
    const s = new Scheduler(db, logger, {
      backoffMs: [1000],
      onPermanentFailure: async (job) => {
        failures.push(job.error);
      },
    });
    // A real DrizzleQueryError: the user text is a parameter of the query that fails.
    s.register('test.query', async () => {
      await db.execute(sql`select ${secret}::text as body, 1 / 0 as n`);
    });
    await s.enqueue('test.query', t0, {}, { maxAttempts: 2 });
    await s.tick(t0);
    const [retried] = await db.select().from(jobs);
    expect(retried).toMatchObject({ attempts: 1, failed: false, lastError: expected });
    await s.tick(at(1000));
    const [failed] = await db.select().from(jobs);
    expect(failed).toMatchObject({ attempts: 2, failed: true, lastError: expected });
    // What app.ts posts to #bot-log is built from job.error.
    expect(failures).toEqual([expected]);
    expect(JSON.stringify([retried, failed, failures])).not.toContain(secret);
  });
});
