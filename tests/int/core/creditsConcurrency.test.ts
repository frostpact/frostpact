import { isNull } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { CreditsStore } from '../../../src/core/credits/store.ts';
import { creditSpends } from '../../../src/core/db/schema.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const store = new CreditsStore(db);
const T = (minutes: number) => new Date(Date.UTC(2026, 11, 10, 10, minutes));

describe('CreditsStore under concurrency', () => {
  // The balance row is locked (SELECT ... FOR UPDATE) by applySync: without it a reservation committed between its
  // read of `reserved` and its write leaves credits that nobody holds until the next sync.
  it('keeps balance + reserved + unsent equal to the platform balance while syncs and uses interleave', async () => {
    const PLATFORM = 1000;
    await store.applySync([], PLATFORM, T(0));
    expect(handle.pool.options.max).toBeGreaterThan(1);

    const use = async (i: number): Promise<void> => {
      if (!(await store.reserve(1))) return;
      if (i % 5 === 0) await store.release(1);
      else await store.commit('writing', T(1));
    };
    const sync = () => store.applySync([], PLATFORM, T(2));
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < 50; i++) {
      jobs.push(use(i));
      if (i % 5 < 2) jobs.push(sync());
    }
    await Promise.all(jobs);

    const unsent = (await db.select().from(creditSpends).where(isNull(creditSpends.sentAt))).reduce(
      (sum, s) => sum + s.credits,
      0,
    );
    const { balance, reserved } = await store.balance();
    expect(reserved).toBe(0);
    expect(balance + reserved + unsent).toBe(PLATFORM);
    await sync();
    expect((await store.balance()).balance).toBe(PLATFORM - unsent);
  });
});
