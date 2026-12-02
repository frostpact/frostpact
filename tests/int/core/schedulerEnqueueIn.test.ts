import pino from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { jobs } from '../../../src/core/db/schema.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const at = new Date('2026-11-24T10:00:00Z');

describe('Scheduler.enqueueIn', () => {
  it('writes the job with the transaction', async () => {
    const scheduler = new Scheduler(db, pino({ level: 'silent' }));
    await db.transaction(async (tx) => {
      await scheduler.enqueueIn(tx, 'test.job', at, { a: 1 }, { dedupeKey: 'test.job:1', maxAttempts: 5 });
    });
    const rows = await db.select().from(jobs);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'test.job',
      payload: { a: 1 },
      dedupeKey: 'test.job:1',
      maxAttempts: 5,
    });
  });

  it('leaves no job when the transaction rolls back', async () => {
    const scheduler = new Scheduler(db, pino({ level: 'silent' }));
    await expect(
      db.transaction(async (tx) => {
        await scheduler.enqueueIn(tx, 'test.job', at, {}, { dedupeKey: 'test.job:1' });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await db.select().from(jobs)).toHaveLength(0);
  });
});
