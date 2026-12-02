import { isNull } from 'drizzle-orm';
import type { Logger } from 'pino';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { jobs } from '../../../src/core/db/schema.ts';
import { registerSyncJobs } from '../../../src/modules/members/index.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import {
  MINUTE_LIMIT_RETRY_MS,
  SYNC_MAIN_JOB,
  SyncService,
} from '../../../src/modules/members/syncService.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { membersEnv } from '../helpers/membersEnv.ts';
import { testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const DAY = 24 * 3_600_000;
/** `approved()` stores looked-up data as synced now: the sync runs "days later". */
const later = (days: number) => new Date(Date.now() + days * DAY);
const noWait = { delayMs: 0, sleep: async () => {} };

async function env() {
  const e = await membersEnv(db);
  return { ...e, sync: new SyncService(e.deps, noWait) };
}

describe('SyncService', () => {
  it('goes on 90 seconds later, without alerting, when the per-minute limit is reached', async () => {
    const { sync, approved, provider, posted, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    provider.unavailable = 'HTTP 429';
    provider.remainingMinute = 0;
    const alerts = posted.length;
    const now = later(2);
    expect(await sync.syncMains(now)).toEqual({
      checked: 0,
      stopped: 'minute_limit',
      more: true,
      nextRunAt: new Date(now.getTime() + MINUTE_LIMIT_RETRY_MS),
    });
    expect(posted).toHaveLength(alerts);
  });

  it('logs the quota left when the per-minute limit is reached', async () => {
    const e = await membersEnv(db);
    const info = vi.fn();
    const logger = { debug: vi.fn(), info, warn: vi.fn(), error: vi.fn() } as unknown as Logger;
    const sync = new SyncService({ ...e.deps, logger }, noWait);
    await e.approved('u1', e.elm.id, 'R2', '100000001');
    e.provider.unavailable = 'HTTP 429';
    e.provider.remainingMinute = 0;
    e.provider.remainingDay = 3200;
    await sync.syncMains(later(2));
    expect(info.mock.calls).toEqual([
      [
        { kind: 'main', remainingMinute: 0, remainingDay: 3200 },
        'Whiteout Stats minute limit reached: sync goes on shortly',
      ],
    ]);
  });

  it('stops for the day, and alerts, when the daily quota is spent too', async () => {
    const { sync, approved, provider, posted, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    provider.unavailable = 'HTTP 429';
    provider.remainingMinute = 0;
    provider.remainingDay = 0;
    expect(await sync.syncMains(later(2))).toEqual({
      checked: 0,
      stopped: 'unavailable',
      more: false,
      nextRunAt: null,
    });
    expect(posted.at(-1)).toBe(s.syncUnavailable('HTTP 429'));
  });

  it('goes on with the sync when the staff channel cannot be read for the alliance alert', async () => {
    const { deps, approved, provider, members, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001', 'Frosty');
    provider.add({ fid: '100000001', nickname: 'Frosty', allianceTag: 'XYZ' });
    const setup = Object.assign(Object.create(deps.setup) as typeof deps.setup, {
      channelId: async (): Promise<never> => {
        throw new Error('database down');
      },
    });
    const sync = new SyncService({ ...deps, setup }, noWait);
    await sync.syncMains(later(2));
    expect(await sync.syncMains(later(3))).toEqual({
      checked: 1,
      stopped: null,
      more: false,
      nextRunAt: null,
    });
    expect((await members.mainAccount(testIdentity('u1')))?.allianceMismatchDays).toBe(2);
  });

  it('refreshes main accounts and the Discord nickname', async () => {
    const { sync, approved, provider, members, gw, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001', 'OldNick');
    provider.add({ fid: '100000001', nickname: 'NewNick', furnaceLevel: 85, allianceRank: 'R4' });
    expect(await sync.syncMains(later(2))).toEqual({
      checked: 1,
      stopped: null,
      more: false,
      nextRunAt: null,
    });
    expect(await members.mainAccount(testIdentity('u1'))).toMatchObject({
      nickname: 'NewNick',
      furnaceLevel: 85,
      ingameRank: 'R4',
      allianceMismatchDays: 0,
      dataSource: 'whiteoutstats',
    });
    expect(gw.members.get('u1')?.nickname).toBe('[ELM] NewNick');
  });

  it('counts the days in another alliance and alerts the staff once, on day 2', async () => {
    const { sync, approved, provider, members, gw, channel, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001', 'Frosty');
    provider.add({ fid: '100000001', nickname: 'Frosty', allianceTag: 'XYZ' });
    const staff = await channel('staff', elm.id);
    const before = gw.messagesIn(staff).length;
    await sync.syncMains(later(2));
    expect((await members.mainAccount(testIdentity('u1')))?.allianceMismatchDays).toBe(1);
    expect(gw.messagesIn(staff)).toHaveLength(before);
    await sync.syncMains(later(3));
    expect(gw.messagesIn(staff).at(-1)).toEqual({
      content: s.mismatchAlert('<@u1>', 'Frosty', 'XYZ', 'ELM'),
      allowedMentions: { parse: [] },
    });
    await sync.syncMains(later(4));
    expect((await members.mainAccount(testIdentity('u1')))?.allianceMismatchDays).toBe(3);
    expect(gw.messagesIn(staff)).toHaveLength(before + 1);
    provider.add({ fid: '100000001', nickname: 'Frosty', allianceTag: 'elm' });
    await sync.syncMains(later(5));
    expect((await members.mainAccount(testIdentity('u1')))?.allianceMismatchDays).toBe(0);
  });

  it('pauses when the daily quota runs low', async () => {
    const { sync, approved, provider, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    await approved('u2', elm.id, 'R2', '100000002');
    provider.add({ fid: '100000001' });
    provider.add({ fid: '100000002' });
    provider.remainingDay = 499;
    expect(await sync.syncMains(later(2))).toEqual({
      checked: 1,
      stopped: 'quota',
      more: false,
      nextRunAt: null,
    });
    expect(provider.calls).toHaveLength(1);
  });

  it('stops and reports when Whiteout Stats is down', async () => {
    const { sync, approved, provider, posted, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    provider.unavailable = 'HTTP 503';
    expect(await sync.syncMains(later(2))).toEqual({
      checked: 0,
      stopped: 'unavailable',
      more: false,
      nextRunAt: null,
    });
    expect(posted.at(-1)).toBe(s.syncUnavailable('HTTP 503'));
  });

  it('skips fresh and non-approved accounts and goes on in batches', async () => {
    const { deps, approved, provider, members, elm } = await env();
    const batched = new SyncService(deps, { ...noWait, batch: 2 });
    for (const [userId, fid] of [
      ['u1', '100000001'],
      ['u2', '100000002'],
      ['u3', '100000003'],
    ] as const) {
      await approved(userId, elm.id, 'R2', fid);
      provider.add({ fid });
    }
    await members.submitRequest(
      testIdentity('u4'),
      elm.id,
      lookedUp('100000004', { dataSource: 'manual' }),
      new Date(),
    );
    provider.add({ fid: '100000004' });
    const now = later(2);
    expect(await batched.syncMains(now)).toEqual({
      checked: 2,
      stopped: null,
      more: true,
      nextRunAt: new Date(now.getTime() + 60_000),
    });
    expect(await batched.syncMains(now)).toEqual({ checked: 1, stopped: null, more: false, nextRunAt: null });
    expect(provider.calls).toHaveLength(3);
    expect(provider.calls).not.toContain('100000004');
  });

  it('updates only the state of farm accounts', async () => {
    const { sync, approved, provider, members, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    await members.addFarm(
      testIdentity('u1'),
      lookedUp('200000001', { nickname: 'Farm', kid: 1000 }),
      5,
      new Date(),
    );
    provider.add({ fid: '200000001', nickname: 'Renamed', kid: 2000 });
    expect(await sync.syncFarms(later(7))).toEqual({
      checked: 1,
      stopped: null,
      more: false,
      nextRunAt: null,
    });
    expect((await members.accounts(testIdentity('u1'))).find((a) => a.kind === 'farm')).toMatchObject({
      kid: 2000,
      nickname: 'Farm',
    });
    expect(provider.calls).toEqual(['200000001']);
  });
});

describe('the sync jobs on the scheduler', () => {
  /** Members env with the real job handlers, batches of 2 and these approved mains, all known to Whiteout Stats. */
  async function scheduled(mains: number) {
    const e = await env();
    registerSyncJobs(e.scheduler, new SyncService(e.deps, { ...noWait, batch: 2 }));
    const fids: string[] = [];
    for (let i = 1; i <= mains; i++) {
      const fid = `10000000${i}`;
      await e.approved(`u${i}`, e.elm.id, 'R2', fid);
      e.provider.add({ fid });
      fids.push(fid);
    }
    const now = later(2);
    const at = (ms: number) => new Date(now.getTime() + ms);
    await e.scheduler.enqueue(SYNC_MAIN_JOB, now, {}, { dedupeKey: SYNC_MAIN_JOB });
    const pending = async () =>
      (await db.select().from(jobs).where(isNull(jobs.doneAt)))
        .map((j) => ({ runAt: j.runAt, dedupeKey: j.dedupeKey }))
        .sort((a, b) => a.runAt.getTime() - b.runAt.getTime());
    return { ...e, fids, now, at, pending };
  }

  it('checks every due main, from the daily run and then from one follow-up after the other', async () => {
    const { scheduler, provider, fids, now, at, pending } = await scheduled(5);
    const daily = { runAt: at(DAY), dedupeKey: SYNC_MAIN_JOB };
    expect(await scheduler.tick(now)).toBe(1);
    expect(await pending()).toEqual([{ runAt: at(60_000), dedupeKey: `${SYNC_MAIN_JOB}:more` }, daily]);
    expect(await scheduler.tick(at(60_000))).toBe(1);
    expect(await pending()).toEqual([{ runAt: at(120_000), dedupeKey: `${SYNC_MAIN_JOB}:more` }, daily]);
    expect(await scheduler.tick(at(120_000))).toBe(1);
    expect(await pending()).toEqual([daily]);
    expect(provider.calls.toSorted()).toEqual(fids);
  });

  it('goes on 90 seconds later when the per-minute limit stops a follow-up', async () => {
    const { scheduler, provider, fids, now, at, pending } = await scheduled(3);
    expect(await scheduler.tick(now)).toBe(1);
    provider.unavailable = 'HTTP 429';
    provider.remainingMinute = 0;
    expect(await scheduler.tick(at(60_000))).toBe(1);
    const retry = 60_000 + MINUTE_LIMIT_RETRY_MS;
    expect(await pending()).toEqual([
      { runAt: at(retry), dedupeKey: `${SYNC_MAIN_JOB}:more` },
      { runAt: at(DAY), dedupeKey: SYNC_MAIN_JOB },
    ]);
    provider.unavailable = null;
    provider.remainingMinute = 50;
    expect(await scheduler.tick(at(retry))).toBe(1);
    expect(await pending()).toEqual([{ runAt: at(DAY), dedupeKey: SYNC_MAIN_JOB }]);
    expect(new Set(provider.calls)).toEqual(new Set(fids));
  });
});
