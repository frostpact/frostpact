import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from './db/client.ts';
import { jobs } from './db/schema.ts';
import { errorMessage, type Logger } from './logger.ts';

export interface JobContext {
  jobId: number;
  attempt: number;
  now: Date;
}

/**
 * What a job asks once it has run. The rows it asks for are written in the transaction that closes this one, after
 * this row is marked done, so they do not clash with the dedupe key of the row that is running.
 * - `runAgainAt`: the same job (type, payload, dedupe key, attempts allowed) runs again at that time. Only for
 *   one-shot jobs: a recurring job already gets its next row (every `everyMs`, same dedupe key) in that
 *   transaction, so its `runAgainAt` is not written and the scheduler logs a warning.
 * - `followUp`: a new row of the same job type, with payload `{}` and this dedupe key, runs at `runAt`. For one-shot
 *   and recurring jobs alike, and on top of the rows above: the next row of a recurring job and the `runAgainAt`
 *   of a one-shot job do not change. A run of the follow-up can leave its own follow-up with the same key (a
 *   chain), since the row that is running is already done when the new one is written. As with `enqueue`, it is
 *   not written when another pending row has that key.
 */
export interface JobOutcome {
  runAgainAt?: Date;
  followUp?: { runAt: Date; dedupeKey: string };
}

export type JobHandler = (payload: unknown, ctx: JobContext) => Promise<void | JobOutcome>;

export interface EnqueueOptions {
  maxAttempts?: number;
  dedupeKey?: string;
}

export interface SchedulerOptions {
  pollMs?: number;
  batchSize?: number;
  lockTimeoutMs?: number;
  backoffMs?: readonly number[];
  onPermanentFailure?: (job: { id: number; type: string; error: string }) => Promise<void>;
}

interface Registration {
  handler: JobHandler;
  everyMs: number | undefined;
}

interface ClaimedRow extends Record<string, unknown> {
  id: string;
  type: string;
  payload: unknown;
  attempts: number;
  max_attempts: number;
  run_at: Date | string;
  dedupe_key: string | null;
}

const DEFAULT_BACKOFF_MS = [60_000, 300_000, 1_500_000] as const;

export class Scheduler {
  private readonly db: Db;
  private readonly logger: Logger;
  private readonly pollMs: number;
  private readonly batchSize: number;
  private readonly lockTimeoutMs: number;
  private readonly backoffMs: readonly number[];
  private readonly onPermanentFailure: SchedulerOptions['onPermanentFailure'];
  private readonly handlers = new Map<string, Registration>();
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;
  private stopped = true;
  private stopRequested = false;

  constructor(db: Db, logger: Logger, opts: SchedulerOptions = {}) {
    this.db = db;
    this.logger = logger;
    this.pollMs = opts.pollMs ?? 15_000;
    this.batchSize = opts.batchSize ?? 10;
    this.lockTimeoutMs = opts.lockTimeoutMs ?? 300_000;
    this.backoffMs = opts.backoffMs ?? DEFAULT_BACKOFF_MS;
    this.onPermanentFailure = opts.onPermanentFailure;
  }

  register(type: string, handler: JobHandler): void {
    this.add(type, { handler, everyMs: undefined });
  }

  registerRecurring(type: string, everyMs: number, handler: JobHandler): void {
    this.add(type, { handler, everyMs });
  }

  async enqueue(
    type: string,
    runAt: Date,
    payload: unknown = {},
    options: EnqueueOptions = {},
  ): Promise<void> {
    await this.insertJob(this.db, type, runAt, payload, options);
  }

  /**
   * Like `enqueue`, inside the caller's transaction: the job exists only if that transaction commits (a row and the
   * job that handles it are written together).
   */
  async enqueueIn(
    executor: Pick<Db, 'insert'>,
    type: string,
    runAt: Date,
    payload: unknown = {},
    options: EnqueueOptions = {},
  ): Promise<void> {
    await this.insertJob(executor, type, runAt, payload, options);
  }

  private async insertJob(
    executor: Pick<Db, 'insert'>,
    type: string,
    runAt: Date,
    payload: unknown,
    options: EnqueueOptions,
  ): Promise<void> {
    await executor
      .insert(jobs)
      .values({
        type,
        runAt,
        payload,
        maxAttempts: options.maxAttempts ?? 3,
        dedupeKey: options.dedupeKey ?? null,
      })
      .onConflictDoNothing({ target: jobs.dedupeKey, where: sql`done_at is null` });
  }

  /**
   * Moves the pending row with that dedupe key to `runAt`. False when there is none, or when
   * it is running now (locked): then it keeps its time.
   */
  async reschedule(dedupeKey: string, runAt: Date): Promise<boolean> {
    const rows = await this.db
      .update(jobs)
      .set({ runAt })
      .where(and(eq(jobs.dedupeKey, dedupeKey), isNull(jobs.doneAt), isNull(jobs.lockedAt)))
      .returning({ id: jobs.id });
    return rows.length > 0;
  }

  /**
   * Deletes the pending rows with these dedupe keys, the jobs of something that no longer exists (an occurrence an edit
   * removed). A row running now (locked) is left alone: its handler finds nothing and does nothing. Returns how many.
   */
  async cancel(dedupeKeys: readonly string[]): Promise<number> {
    if (dedupeKeys.length === 0) return 0;
    const rows = await this.db
      .delete(jobs)
      .where(and(inArray(jobs.dedupeKey, [...dedupeKeys]), isNull(jobs.doneAt), isNull(jobs.lockedAt)))
      .returning({ id: jobs.id });
    return rows.length;
  }

  async ensureRecurring(now = new Date()): Promise<void> {
    for (const [type, reg] of this.handlers) {
      if (reg.everyMs !== undefined) await this.enqueue(type, now, {}, { dedupeKey: type });
    }
  }

  async tick(now = new Date()): Promise<number> {
    const staleBefore = new Date(now.getTime() - this.lockTimeoutMs);
    const claimed = await this.db.execute<ClaimedRow>(sql`
      update jobs set locked_at = ${now}
      where id in (
        select id from jobs
        where done_at is null and run_at <= ${now}
          and (locked_at is null or locked_at < ${staleBefore})
        order by run_at
        limit ${this.batchSize}
        for update skip locked
      )
      returning id, type, payload, attempts, max_attempts, run_at, dedupe_key`);
    // RETURNING does not keep the ORDER BY of the subquery: run the claimed jobs in the order they were due.
    const rows = [...claimed.rows].sort(
      (a, b) => new Date(a.run_at).getTime() - new Date(b.run_at).getTime() || Number(a.id) - Number(b.id),
    );
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row === undefined) continue;
      if (this.stopRequested) {
        await this.release(rows.slice(i));
        break;
      }
      try {
        await this.runOne(row, now);
      } catch (err) {
        this.logger.error({ err, jobId: Number(row.id), type: row.type }, 'job processing error');
      }
    }
    return rows.length;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.stopRequested = false;
    const loop = async (): Promise<void> => {
      if (this.stopped) return;
      this.running = this.tick().catch((err: unknown) => this.logger.error({ err }, 'scheduler tick failed'));
      await this.running;
      if (!this.stopped) this.timer = setTimeout(() => void loop(), this.pollMs);
    };
    void loop();
  }

  /**
   * True from the moment stop() is called (the bot is shutting down) until the next start(). A job that works in a
   * loop (the gift code queue) checks it before each step and ends its run, so the stop does not wait for it.
   */
  stopping(): boolean {
    return this.stopRequested;
  }

  async stop(timeoutMs = 20_000): Promise<void> {
    this.stopped = true;
    this.stopRequested = true;
    if (this.timer) clearTimeout(this.timer);
    if (!this.running) return;
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.running,
        new Promise((resolve) => {
          timeout = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private async release(rows: readonly ClaimedRow[]): Promise<void> {
    const ids = rows.map((r) => Number(r.id));
    if (ids.length === 0) return;
    await this.db.update(jobs).set({ lockedAt: null }).where(inArray(jobs.id, ids));
  }

  private add(type: string, reg: Registration): void {
    if (this.handlers.has(type)) throw new Error(`Duplicate job handler: ${type}`);
    this.handlers.set(type, reg);
  }

  private async runOne(row: ClaimedRow, now: Date): Promise<void> {
    const id = Number(row.id);
    const attempt = row.attempts + 1;
    const reg = this.handlers.get(row.type);
    if (!reg) {
      await this.fail(
        id,
        row.type,
        attempt,
        row.max_attempts,
        `No handler registered for "${row.type}"`,
        now,
        undefined,
      );
      return;
    }
    let outcome: void | JobOutcome;
    try {
      outcome = await reg.handler(row.payload, { jobId: id, attempt, now });
    } catch (err) {
      // Stored in last_error and, on the last attempt, posted to #bot-log: no query parameters (user text).
      const message = errorMessage(err);
      this.logger.warn({ err, jobId: id, type: row.type, attempt }, 'job failed');
      await this.fail(id, row.type, attempt, row.max_attempts, message, now, reg.everyMs);
      return;
    }
    const recurring = reg.everyMs !== undefined;
    if (recurring && outcome?.runAgainAt) {
      this.logger.warn(
        { jobId: id, type: row.type },
        'a recurring job cannot run again early: it runs at its next interval',
      );
    }
    try {
      await this.db.transaction(async (tx) => {
        await tx.update(jobs).set({ attempts: attempt, lockedAt: null, doneAt: now }).where(eq(jobs.id, id));
        if (reg.everyMs !== undefined) {
          await this.insertJob(
            tx,
            row.type,
            new Date(now.getTime() + reg.everyMs),
            {},
            { dedupeKey: row.type },
          );
        }
        if (!recurring && outcome?.runAgainAt) {
          await this.insertJob(tx, row.type, outcome.runAgainAt, row.payload, {
            maxAttempts: row.max_attempts,
            dedupeKey: row.dedupe_key ?? undefined,
          });
        }
        // After the update above: this row may carry the follow-up's key, which is free only once it is done.
        if (outcome?.followUp) {
          await this.insertJob(
            tx,
            row.type,
            outcome.followUp.runAt,
            {},
            { dedupeKey: outcome.followUp.dedupeKey },
          );
        }
      });
    } catch (err) {
      // The row stays locked and is picked up again after lockTimeoutMs.
      this.logger.error({ err, jobId: id, type: row.type }, 'job completion failed');
    }
  }

  private async fail(
    id: number,
    type: string,
    attempt: number,
    maxAttempts: number,
    message: string,
    now: Date,
    everyMs: number | undefined,
  ): Promise<void> {
    if (attempt >= maxAttempts) {
      await this.db
        .update(jobs)
        .set({ attempts: attempt, lastError: message, lockedAt: null, doneAt: now, failed: true })
        .where(eq(jobs.id, id));
      if (everyMs !== undefined)
        await this.enqueue(type, new Date(now.getTime() + everyMs), {}, { dedupeKey: type });
      try {
        await this.onPermanentFailure?.({ id, type, error: message });
      } catch (err) {
        this.logger.error({ err, jobId: id, type }, 'onPermanentFailure threw');
      }
      return;
    }
    const delay = this.backoffMs[Math.min(attempt - 1, this.backoffMs.length - 1)] ?? 60_000;
    await this.db
      .update(jobs)
      .set({ attempts: attempt, lastError: message, lockedAt: null, runAt: new Date(now.getTime() + delay) })
      .where(eq(jobs.id, id));
  }
}
