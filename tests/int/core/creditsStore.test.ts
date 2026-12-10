import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { CREDIT_COSTS, CreditsStore } from '../../../src/core/credits/store.ts';
import { creditBalance, creditSpends } from '../../../src/core/db/schema.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const store = new CreditsStore(db);
const T = (minutes: number) => new Date(Date.UTC(2026, 11, 10, 10, minutes));

/** Puts the local balance at `n` (what a sync does), so a test starts from a known amount. */
const setBalance = (n: number) => store.applySync([], n, T(0));

describe('CreditsStore', () => {
  it('prices the actions', () => {
    expect(CREDIT_COSTS).toEqual({ writing: 1, writing_screenshot: 2 });
  });

  it('reads 0, 0, 0, null while there is no row', async () => {
    expect(await store.balance()).toEqual({ balance: 0, reserved: 0, unsent: 0, syncedAt: null });
  });

  it('refuses a reservation on a missing row and leaves it missing or at 0', async () => {
    expect(await store.reserve(1)).toBe(false);
    expect((await store.balance()).balance).toBe(0);
  });

  it('reserves what is there and keeps the balance when it is not enough', async () => {
    await setBalance(3);
    expect(await store.reserve(2)).toBe(true);
    expect((await store.balance()).balance).toBe(1);
    expect(await store.reserve(2)).toBe(false);
    expect((await store.balance()).balance).toBe(1);
  });

  it('lets only one of two concurrent reservations take the last credit', async () => {
    await setBalance(1);
    const results = await Promise.all([store.reserve(1), store.reserve(1)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await store.balance()).balance).toBe(0);
  });

  it('releases a reservation', async () => {
    await setBalance(2);
    await store.reserve(2);
    expect(await store.balance()).toMatchObject({ balance: 0, reserved: 2 });
    await store.release(2);
    expect(await store.balance()).toMatchObject({ balance: 2, reserved: 0 });
  });

  it('counts a reservation in a sync: reserve, sync, a second reserve fails; commit, next sync, balance 0', async () => {
    await setBalance(1);
    expect(await store.reserve(1)).toBe(true);
    await store.applySync([], 1, T(1));
    expect(await store.balance()).toMatchObject({ balance: 0, reserved: 1 });
    expect(await store.reserve(1)).toBe(false);
    const id = await store.commit('writing', T(2));
    expect(await store.balance()).toMatchObject({ balance: 0, reserved: 0, unsent: 1 });
    await store.applySync([], 1, T(3));
    expect((await store.balance()).balance).toBe(0);
    await store.applySync([id], 0, T(4));
    expect(await store.balance()).toMatchObject({ balance: 0, unsent: 0 });
  });

  it('gives no phantom credit when a sync falls between a reserve and its release', async () => {
    await setBalance(2);
    await store.reserve(1);
    await store.applySync([], 2, T(1));
    expect((await store.balance()).balance).toBe(1);
    await store.release(1);
    expect(await store.balance()).toMatchObject({ balance: 2, reserved: 0 });
  });

  it('never lets reserved go below 0', async () => {
    await store.release(2);
    expect(await store.balance()).toMatchObject({ balance: 2, reserved: 0 });
    await store.commit('writing', T(1));
    expect((await store.balance()).reserved).toBe(0);
  });

  it('rejects a reservation or a release that is not a positive integer', async () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      await expect(store.reserve(bad)).rejects.toThrow(/positive integer/);
      await expect(store.release(bad)).rejects.toThrow(/positive integer/);
    }
  });

  it('rejects a platform balance that is not a non-negative integer', async () => {
    for (const bad of [-1, 1.5, Number.NaN]) {
      await expect(store.applySync([], bad, T(1))).rejects.toThrow(/non-negative integer/);
    }
  });

  it('is held by the CHECKs of the tables', async () => {
    await setBalance(1);
    await expect(db.execute(sql`update credit_balance set balance = -1`)).rejects.toThrow();
    await expect(db.execute(sql`update credit_balance set reserved = -1`)).rejects.toThrow();
    const spend = (action: string, credits: number) =>
      db.execute(sql`insert into credit_spends (at, action, credits) values (now(), ${action}, ${credits})`);
    await expect(spend('nope', 1)).rejects.toThrow();
    await expect(spend('writing', 0)).rejects.toThrow();
    await expect(spend('writing', -1)).rejects.toThrow();
    await spend('writing', 1);
  });

  it('commits a spend that is not sent yet, and gives its id', async () => {
    const id = await store.commit('writing_screenshot', T(1));
    const rows = await db.select().from(creditSpends);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id, action: 'writing_screenshot', credits: 2, sentAt: null });
    expect(rows[0]?.at).toEqual(T(1));
    expect((await store.balance()).unsent).toBe(1);
  });

  it('lists the unsent spends oldest first, up to the limit', async () => {
    const late = await store.commit('writing', T(5));
    const early = await store.commit('writing_screenshot', T(1));
    const mid = await store.commit('writing', T(3));
    expect(await store.unsent(2)).toEqual([
      { id: early, action: 'writing_screenshot', credits: 2, at: T(1) },
      { id: mid, action: 'writing', credits: 1, at: T(3) },
    ]);
    expect((await store.unsent(10)).map((s) => s.id)).toEqual([early, mid, late]);
  });

  it('marks the accepted spends and sets the balance to the platform minus the unaccepted ones', async () => {
    const a = await store.commit('writing', T(1));
    const b = await store.commit('writing_screenshot', T(2));
    await store.applySync([a], 10, T(9));
    expect(await store.balance()).toEqual({ balance: 8, reserved: 0, unsent: 1, syncedAt: T(9) });
    expect((await store.unsent(10)).map((s) => s.id)).toEqual([b]);
  });

  it('never goes below 0 after a sync', async () => {
    await store.commit('writing_screenshot', T(1));
    await store.applySync([], 1, T(9));
    expect((await store.balance()).balance).toBe(0);
  });

  it('ignores an accepted id it does not know, and one already sent keeps its first date', async () => {
    const a = await store.commit('writing', T(1));
    await store.applySync([a, '00000000-0000-4000-8000-000000000000'], 5, T(2));
    await store.applySync([a], 5, T(3));
    const [row] = await db.select().from(creditSpends);
    expect(row?.sentAt).toEqual(T(2));
    expect((await store.balance()).balance).toBe(5);
  });

  it('keeps one balance row at most', async () => {
    await setBalance(1);
    await setBalance(2);
    await store.reserve(1);
    await store.release(1);
    expect(await db.select().from(creditBalance)).toHaveLength(1);
    await expect(db.execute(sql`insert into credit_balance (id, balance) values (2, 0)`)).rejects.toThrow();
  });

  it('release creates the row when it is missing', async () => {
    await store.release(2);
    expect((await store.balance()).balance).toBe(2);
  });

  it('resetReserved gives back what a crash left reserved and zeroes it', async () => {
    await setBalance(5);
    expect(await store.reserve(2)).toBe(true);
    expect(await store.balance()).toMatchObject({ balance: 3, reserved: 2 });
    await store.resetReserved();
    expect(await store.balance()).toMatchObject({ balance: 5, reserved: 0 });
  });

  it('resetReserved does nothing without a row', async () => {
    await store.resetReserved();
    expect(await store.balance()).toEqual({ balance: 0, reserved: 0, unsent: 0, syncedAt: null });
  });
});
