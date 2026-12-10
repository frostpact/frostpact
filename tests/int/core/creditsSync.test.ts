import pino from 'pino';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlatformCredits, PlatformSyncOutcome } from '../../../src/adapters/platformCredits.ts';
import { creditSpends, jobs } from '../../../src/core/db/schema.ts';
import { CreditsService, createCreditsService } from '../../../src/core/credits/service.ts';
import { syncCredits } from '../../../src/core/credits/sync.ts';
import { CreditsStore } from '../../../src/core/credits/store.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const store = new CreditsStore(db);
const T = (minutes: number) => new Date(Date.UTC(2026, 11, 10, 10, minutes));
const silent = pino({ level: 'silent' });

function fakePlatform(answer: (ids: string[]) => PlatformSyncOutcome) {
  const calls: { id: string }[][] = [];
  const platform: PlatformCredits = {
    sync: async (spends) => {
      calls.push(spends.map((s) => ({ id: s.id })));
      return answer(spends.map((s) => s.id));
    },
  };
  return { platform, calls };
}
const run = (platform: PlatformCredits, logger = silent) =>
  syncCredits({ store, platform, logger, now: () => T(30) });

describe('syncCredits', () => {
  it('sends the unsent spends, marks the accepted, and sets the balance as P2', async () => {
    const a = await store.commit('writing', T(1));
    await store.commit('writing_screenshot', T(2));
    const { platform, calls } = fakePlatform(() => ({ status: 'ok', accepted: [a], balance: 10 }));
    expect(await run(platform)).toBe('ok');
    expect(calls[0]).toHaveLength(2);
    // 10 on the platform, 2 credits still unsent.
    expect(await store.balance()).toEqual({ balance: 8, reserved: 0, unsent: 1, syncedAt: T(30) });
  });

  it('keeps the credits of a reservation in progress out of the balance', async () => {
    await store.applySync([], 5, T(0));
    expect(await store.reserve(2)).toBe(true);
    const { platform } = fakePlatform(() => ({ status: 'ok', accepted: [], balance: 5 }));
    await run(platform);
    expect(await store.balance()).toMatchObject({ balance: 3, reserved: 2 });
  });

  it('sends at most 100, the oldest first', async () => {
    for (let i = 0; i < 101; i++) await store.commit('writing', new Date(T(0).getTime() + i * 1000));
    const oldest = (await store.unsent(100)).map((s) => s.id);
    const { platform, calls } = fakePlatform((ids) => ({ status: 'ok', accepted: ids, balance: 50 }));
    await run(platform);
    expect(calls[0]?.map((s) => s.id)).toEqual(oldest);
    expect((await store.balance()).unsent).toBe(1);
  });

  it('changes nothing and logs only the reason when the platform is unavailable', async () => {
    await store.applySync([], 4, T(0));
    await store.commit('writing', T(1));
    const before = await store.balance();
    const warn = vi.fn();
    const logger = { warn, info: vi.fn(), error: vi.fn() } as unknown as pino.Logger;
    const { platform } = fakePlatform(() => ({ status: 'unavailable', reason: 'HTTP 500' }));
    expect(await run(platform, logger)).toBe('unavailable');
    expect(await store.balance()).toEqual(before);
    expect(JSON.stringify(warn.mock.calls)).toContain('HTTP 500');
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/Bearer|spends/);
  });

  it('keeps one spend when the platform accepts it twice', async () => {
    const a = await store.commit('writing', T(1));
    const { platform } = fakePlatform(() => ({ status: 'ok', accepted: [a, a], balance: 3 }));
    await run(platform);
    await run(platform);
    const rows = await db.select().from(creditSpends);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sentAt).not.toBeNull();
  });

  it('ignores accepted ids it did not send', async () => {
    const a = await store.commit('writing', T(1));
    const { platform } = fakePlatform(() => ({
      status: 'ok',
      accepted: ['00000000-0000-4000-8000-000000000000'],
      balance: 3,
    }));
    await run(platform);
    expect((await store.balance()).unsent).toBe(1);
    expect(a).toBeDefined();
  });

  it('calls the platform even with nothing to send (it reads the balance)', async () => {
    const { platform, calls } = fakePlatform(() => ({ status: 'ok', accepted: [], balance: 9 }));
    await run(platform);
    expect(calls).toEqual([[]]);
    expect((await store.balance()).balance).toBe(9);
  });
});

describe('CreditsService', () => {
  const make = () => {
    const scheduler = new Scheduler(db, silent);
    const { platform } = fakePlatform(() => ({ status: 'ok', accepted: [], balance: 5 }));
    const service = new CreditsService({ store, platform, scheduler, logger: silent, now: () => T(30) });
    return { scheduler, service };
  };

  it('start zeroes the stranded reservations and registers the recurring sync', async () => {
    await store.applySync([], 5, T(0));
    await store.reserve(2);
    const { scheduler, service } = make();
    const spy = vi.spyOn(scheduler, 'registerRecurring');
    await service.start();
    expect(await store.balance()).toMatchObject({ balance: 5, reserved: 0 });
    expect(spy).toHaveBeenCalledWith('credits.sync', 60_000, expect.any(Function));
  });

  it('reserves, commits (queueing one deduplicated sync) and releases', async () => {
    await store.applySync([], 3, T(0));
    const { service } = make();
    expect(await service.reserve('writing_screenshot')).toBe(true);
    expect(await service.reserve('writing_screenshot')).toBe(false);
    await service.commit('writing_screenshot', T(1));
    expect(await service.reserve('writing')).toBe(true);
    await service.release('writing');
    expect(await service.status()).toMatchObject({ balance: 1, reserved: 0 });
  });

  it('queues an immediate sync after a spend, next to the recurring one, and bursts collapse into one', async () => {
    const { scheduler, service } = make();
    await service.start();
    await scheduler.ensureRecurring(T(0));
    await service.commit('writing', T(1));
    await service.commit('writing', T(2));
    const pending = (await db.select().from(jobs)).filter((j) => j.doneAt === null);
    const now = pending.filter((j) => j.type === 'credits.sync.now');
    expect(now).toHaveLength(1);
    expect(now[0]?.runAt).toEqual(T(30));
    expect(pending.filter((j) => j.type === 'credits.sync')).toHaveLength(1);
    // The immediate run is a job the scheduler can run: it syncs.
    expect(await scheduler.tick(T(30))).toBeGreaterThanOrEqual(1);
    expect((await store.balance()).syncedAt).toEqual(T(30));
  });
});

describe('without credits', () => {
  it('runs a credits job left pending by an earlier run, succeeds and creates no new row', async () => {
    const scheduler = new Scheduler(db, silent);
    const service = createCreditsService({
      config: { platform: null, gitSha: 'abcdef1' },
      db,
      scheduler,
      logger: silent,
      now: () => T(30),
    });
    expect(service).toBeNull();
    await scheduler.enqueue('credits.sync', T(0), {}, { dedupeKey: 'credits.sync' });
    await scheduler.enqueue('credits.sync.now', T(0), {}, { dedupeKey: 'credits.sync.now' });
    expect(await scheduler.tick(T(30))).toBe(2);
    await scheduler.ensureRecurring(T(31));
    const rows = await db.select().from(jobs);
    expect(rows).toHaveLength(2);
    expect(rows.every((j) => j.doneAt !== null && !j.failed)).toBe(true);
  });
});

describe('CreditsService.commit', () => {
  it('logs the error of a sync that could not be queued, and still commits', async () => {
    await store.applySync([], 3, T(0));
    const warn = vi.fn();
    const err = new Error('insert failed');
    const service = new CreditsService({
      store,
      platform: fakePlatform(() => ({ status: 'unavailable', reason: 'x' })).platform,
      scheduler: {
        register: () => {},
        registerRecurring: () => {},
        enqueue: async () => {
          throw err;
        },
      },
      logger: { warn },
      now: () => T(30),
    });
    await service.commit('writing', T(1));
    expect(warn).toHaveBeenCalledWith({ err }, 'credits sync not queued');
    expect((await store.balance()).unsent).toBe(1);
  });
});
