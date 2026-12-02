import { DrizzleQueryError, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  alliances,
  giftCodeQueue,
  giftCodeRedemptions,
  giftCodes,
  playerAccounts,
} from '../../../src/core/db/schema.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { DAY, giftcodesEnv, MINUTE, NOW, plus } from '../helpers/giftcodesEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const rows = async () =>
  (
    await db.select().from(giftCodeRedemptions).orderBy(giftCodeRedemptions.code, giftCodeRedemptions.fid)
  ).map((r) => [r.code, r.fid, r.status]);

describe('GiftCodeRepo', () => {
  it('adds a code once, and the same code in other letter case only after the first one closed', async () => {
    const { repo } = await giftcodesEnv(db);
    const first = await repo.addCode('VAX5g254j', 'auto', null, NOW);
    expect(first).toMatchObject({
      added: true,
      row: { code: 'VAX5g254j', status: 'validating', source: 'auto' },
    });
    expect(await repo.addCode('VAX5g254j', 'manual', testIdentity('r4'), NOW)).toMatchObject({
      added: false,
      row: { code: 'VAX5g254j', source: 'auto' },
    });
    expect(await repo.addCode('vax5G254J', 'manual', testIdentity('r4'), NOW)).toMatchObject({
      added: false,
      row: { code: 'VAX5g254j' },
    });
    await repo.closeCode('VAX5g254j', 'invalid', NOW);
    expect(await repo.addCode('vax5G254J', 'manual', testIdentity('r4'), NOW)).toMatchObject({
      added: true,
      row: { code: 'vax5G254J', addedBy: testIdentity('r4') },
    });
  });

  it('adds one code when the same code comes twice at the same time in other letter case', async () => {
    const { repo } = await giftcodesEnv(db);
    // Both reads find nothing, both insert: the unique index on lower(code) lets only one row in.
    const results = await Promise.all([
      repo.addCode('VAX5g254j', 'auto', null, NOW),
      repo.addCode('vax5G254J', 'manual', testIdentity('r4'), NOW),
    ]);
    expect(results.filter((r) => r.added)).toHaveLength(1);
    const [winner] = results.filter((r) => r.added);
    expect(results.map((r) => r.row.code)).toEqual([winner?.row.code, winner?.row.code]);
    expect(await db.select({ code: giftCodes.code }).from(giftCodes)).toHaveLength(1);
  });

  it('keeps the queue state in its single row', async () => {
    const { repo } = await giftcodesEnv(db);
    await repo.setUnknownStreak(1);
    const err = await db
      .insert(giftCodeQueue)
      .values({ id: 2 })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(DrizzleQueryError);
    expect((err as DrizzleQueryError).cause).toMatchObject({
      code: '23514',
      constraint: 'gift_code_queue_one_row',
    });
    expect(await db.select({ id: giftCodeQueue.id }).from(giftCodeQueue)).toEqual([{ id: 1 }]);
  });

  it('pauses and resumes the queue once, starting the counts again', async () => {
    const { repo } = await giftcodesEnv(db);
    expect(await repo.queue()).toEqual({
      paused: false,
      pausedReason: null,
      pausedAt: null,
      unknownStreak: 0,
      sourceFailures: 0,
    });
    await repo.setUnknownStreak(9);
    await repo.setSourceFailures(2);
    await repo.addCode('ELM2026', 'manual', null, NOW);
    await repo.retryCanary('ELM2026', 3, plus(NOW, MINUTE));
    expect(await repo.pause('HTTP 403', NOW)).toBe(true);
    expect(await repo.pause('again', NOW)).toBe(false);
    expect(await repo.queue()).toMatchObject({
      paused: true,
      pausedReason: 'HTTP 403',
      pausedAt: NOW,
      unknownStreak: 9,
    });
    expect(await repo.resume()).toBe(true);
    expect(await repo.resume()).toBe(false);
    expect(await repo.queue()).toEqual({
      paused: false,
      pausedReason: null,
      pausedAt: null,
      unknownStreak: 0,
      sourceFailures: 2,
    });
    expect(await repo.getCode('ELM2026')).toMatchObject({ attempts: 0, nextAttemptAt: null });
  });

  it('finds the canary: a registered account with its state, else the first account with gift codes on', async () => {
    const { repo, member, elm, abc } = await giftcodesEnv(db);
    await db.update(alliances).set({ kid: 5678 }).where(eq(alliances.id, elm.id));
    expect(await repo.firstEligible()).toBeNull();
    expect(await repo.mainAllianceKid()).toBe(5678);
    await member('a1', abc.id, '100000001', { on: false });
    await member('e1', elm.id, '100000002', {
      main: { kid: null, furnaceLevel: 30 },
      farms: [{ fid: '200000002', kid: null }],
    });
    await member('e2', elm.id, '100000003', { main: { furnaceLevel: 80 } });
    // A main account without a state uses its alliance's; a farm without one has none.
    expect(await repo.account('100000002')).toEqual({
      fid: '100000002',
      identityId: testIdentity('e1'),
      discordUserId: 'e1',
      kind: 'main',
      nickname: 'Chief002',
      kid: 5678,
    });
    expect(await repo.account('200000002')).toMatchObject({ kind: 'farm', kid: null });
    expect(await repo.account('999999999')).toBeNull();
    // Main accounts first, the highest furnace first; gift codes off never.
    expect(await repo.firstEligible()).toMatchObject({ fid: '100000003', kid: 1234 });
  });

  it('gives a new code to the approved members with gift codes on, and only to them', async () => {
    const { repo, member, members, elm } = await giftcodesEnv(db);
    await member('on', elm.id, '100000001', { farms: [{ fid: '200000001' }] });
    await member('off', elm.id, '100000002', { on: false });
    await member('gone', elm.id, '100000003');
    await members.markLeft([testIdentity('gone')]);
    await members.submitRequest(testIdentity('wait'), elm.id, lookedUp('100000004'), NOW);
    // Even with the flag on (written straight in the database), only approved members count.
    const forced = await db
      .update(playerAccounts)
      .set({ giftcodesEnabled: true })
      .where(inArray(playerAccounts.identityId, [testIdentity('gone'), testIdentity('wait')]))
      .returning({ fid: playerAccounts.fid });
    expect(forced).toHaveLength(2);
    await repo.addCode('ELM2026', 'manual', null, NOW);
    expect(await repo.activate('ELM2026', plus(NOW, MINUTE))).toBe(2);
    expect(await repo.getCode('ELM2026')).toMatchObject({ status: 'active', validatedAt: plus(NOW, MINUTE) });
    expect(await rows()).toEqual([
      ['ELM2026', '100000001', 'pending'],
      ['ELM2026', '200000001', 'pending'],
    ]);
  });

  it('activates only a code that is still validating', async () => {
    const { repo, member, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001');
    await repo.addCode('ELM2026', 'manual', null, NOW);
    await repo.closeCode('ELM2026', 'expired', NOW);
    expect(await repo.activate('ELM2026', NOW)).toBe(0);
    expect(await repo.getCode('ELM2026')).toMatchObject({ status: 'expired', validatedAt: null });
    expect(await rows()).toEqual([]);
    expect(await repo.activate('NEVERSEEN', NOW)).toBe(0);
    expect(await rows()).toEqual([]);
  });

  it('backfills new accounts with the codes of the last days, and a completed code is active again', async () => {
    const { repo, member, members, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001');
    for (const [code, age] of [
      ['NEW1', 2],
      ['OLD1', 20],
    ] as const) {
      await repo.addCode(code, 'manual', null, plus(NOW, -age * DAY));
      await repo.activate(code, NOW);
      await repo.finishRow(code, '100000001', 'success', null, 1, NOW);
      expect(await repo.completeIfDone(code)).toBe(true);
    }
    await repo.addCode('BAD1', 'manual', null, NOW);
    await repo.closeCode('BAD1', 'invalid', NOW);
    await member('u2', elm.id, '100000002');
    await members.setGiftcodes(testIdentity('u1'), true);
    const since = plus(NOW, -14 * DAY);
    expect(await repo.backfill(since, NOW)).toBe(1);
    expect(await repo.backfill(since, NOW)).toBe(0);
    expect(await rows()).toEqual([
      ['NEW1', '100000001', 'success'],
      ['NEW1', '100000002', 'pending'],
      ['OLD1', '100000001', 'success'],
    ]);
    expect((await repo.getCode('NEW1'))?.status).toBe('active');
    expect((await repo.getCode('OLD1'))?.status).toBe('completed');
  });

  it('backfill makes a completed code that still has a pending row active again', async () => {
    const { repo, member, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001');
    await member('u2', elm.id, '100000002');
    await repo.addCode('DONE1', 'manual', null, NOW);
    await repo.activate('DONE1', NOW);
    await repo.finishRow('DONE1', '100000001', 'success', null, 1, NOW);
    await repo.finishRow('DONE1', '100000002', 'success', null, 1, NOW);
    expect(await repo.completeIfDone('DONE1')).toBe(true);
    // A completed code with a pending row, written straight in the database: no run of the queue picks it up.
    await repo.addCode('LOST1', 'manual', null, NOW);
    await repo.activate('LOST1', NOW);
    await repo.finishRow('LOST1', '100000001', 'success', null, 1, NOW);
    await db.update(giftCodes).set({ status: 'completed' }).where(eq(giftCodes.code, 'LOST1'));
    expect(await repo.hasWork()).toBe(false);
    expect(await repo.nextDue(NOW)).toBeNull();
    // The row is there already, so nothing is added; the code takes requests again.
    expect(await repo.backfill(plus(NOW, -14 * DAY), NOW)).toBe(0);
    expect((await repo.getCode('LOST1'))?.status).toBe('active');
    expect((await repo.getCode('DONE1'))?.status).toBe('completed');
    expect(await repo.hasWork()).toBe(true);
    expect(await repo.nextDue(NOW)).toMatchObject({ code: 'LOST1', fid: '100000002', eligible: true });
  });

  it('hands out the due rows in order and says when the next one is due', async () => {
    const { repo, member, members, elm, abc } = await giftcodesEnv(db);
    expect(await repo.hasWork()).toBe(false);
    await db.update(alliances).set({ kid: 5678 }).where(eq(alliances.id, abc.id));
    await member('b', abc.id, '100000009', { main: { kid: null } });
    await member('a', elm.id, '100000001', { farms: [{ fid: '100000000', kid: null }] });
    await repo.addCode('SECOND', 'manual', null, plus(NOW, MINUTE));
    await repo.addCode('FIRST', 'manual', null, NOW);
    expect(await repo.hasWork()).toBe(true);
    expect(await repo.nextValidating(NOW)).toMatchObject({ code: 'FIRST' });
    await repo.retryCanary('FIRST', 1, plus(NOW, 5 * MINUTE));
    expect(await repo.nextValidating(NOW)).toMatchObject({ code: 'SECOND' });
    expect(await repo.nextWakeUp(NOW)).toEqual(plus(NOW, 5 * MINUTE));
    // A time already gone is not a wake-up: that code is due now.
    expect(await repo.nextWakeUp(plus(NOW, 5 * MINUTE))).toBeNull();
    await repo.activate('FIRST', NOW);
    await repo.activate('SECOND', NOW);
    expect(await repo.nextWakeUp(NOW)).toBeNull();
    // The oldest code first, main accounts before farms.
    expect(await repo.nextDue(NOW)).toEqual({
      code: 'FIRST',
      attempts: 0,
      eligible: true,
      fid: '100000001',
      identityId: testIdentity('a'),
      discordUserId: 'a',
      kind: 'main',
      nickname: 'Chief001',
      kid: 1234,
    });
    await repo.retryRow('FIRST', '100000001', 'HTTP 503', 1, plus(NOW, 30_000), NOW);
    expect(await repo.nextDue(NOW)).toMatchObject({ code: 'FIRST', fid: '100000009', kid: 5678 });
    await repo.finishRow('FIRST', '100000009', 'success', null, 1, NOW);
    expect(await repo.nextDue(NOW)).toMatchObject({
      code: 'FIRST',
      fid: '100000000',
      kind: 'farm',
      kid: null,
    });
    expect(await repo.nextWakeUp(NOW)).toEqual(plus(NOW, 30_000));
    // Gift codes turned off: the row is still handed out, as not eligible.
    await members.setGiftcodes(testIdentity('a'), false);
    expect(await repo.nextDue(NOW)).toMatchObject({ fid: '100000000', eligible: false });
    await repo.dropRow('FIRST', '100000000');
    expect(await repo.nextDue(plus(NOW, 30_000))).toMatchObject({
      code: 'FIRST',
      fid: '100000001',
      attempts: 1,
    });
    expect(await repo.counts('FIRST')).toEqual({
      pending: 1,
      success: 1,
      already_claimed: 0,
      failed: 0,
      skipped: 0,
    });
    expect(await repo.completeIfDone('FIRST')).toBe(false);
    await repo.finishRow('FIRST', '100000001', 'success', null, 2, NOW);
    expect(await repo.completeIfDone('FIRST')).toBe(true);
    await repo.closeCode('SECOND', 'used_up', NOW);
    expect(await repo.hasWork()).toBe(false);
  });

  it('leaves no pending row on a code closed while a backfill is adding rows to it', async () => {
    const { repo, member, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001');
    await repo.addCode('LIVE1', 'manual', null, NOW);
    await repo.activate('LIVE1', NOW);
    await repo.addCode('DONE1', 'manual', null, NOW);
    await repo.activate('DONE1', NOW);
    await repo.finishRow('DONE1', '100000001', 'success', null, 1, NOW);
    expect(await repo.completeIfDone('DONE1')).toBe(true);
    await member('u2', elm.id, '100000002');
    // Another connection holds DONE1: the backfill adds the rows of u2, then waits to make DONE1 active again.
    const holder = await handle.pool.connect();
    const waiting = async () =>
      (
        await db.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
        )
      ).rows[0]?.n ?? 0;
    try {
      await holder.query('begin');
      await holder.query(`select 1 from gift_codes where code = 'DONE1' for no key update`);
      const backfill = repo.backfill(plus(NOW, -14 * DAY), NOW);
      await vi.waitFor(async () => expect(await waiting()).toBe(1));
      // Meanwhile the game closes LIVE1: the close is done, or waits for the backfill.
      const close = repo.closeCode('LIVE1', 'expired', NOW);
      await Promise.race([close, vi.waitFor(async () => expect(await waiting()).toBe(2))]);
      await holder.query('commit');
      await Promise.all([backfill, close]);
    } finally {
      holder.release();
    }
    expect((await repo.getCode('LIVE1'))?.status).toBe('expired');
    expect((await rows()).filter(([code]) => code === 'LIVE1')).toEqual([
      ['LIVE1', '100000001', 'skipped'],
      ['LIVE1', '100000002', 'skipped'],
    ]);
    // /profile counts no pending request on the closed code.
    expect(
      (await repo.recentForUser(testIdentity('u2'), 5)).find((c) => c.code === 'LIVE1')?.counts.pending,
    ).toBe(0);
  });

  it('gives no row of a code being closed to a backfill that runs meanwhile', async () => {
    const { repo, member, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001');
    await repo.addCode('LIVE1', 'manual', null, NOW);
    await repo.activate('LIVE1', NOW);
    await member('u2', elm.id, '100000002');
    // Another connection holds the row of u1: the close marks LIVE1 expired, then waits to skip that row.
    const holder = await handle.pool.connect();
    const waiting = async () =>
      (
        await db.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
        )
      ).rows[0]?.n ?? 0;
    try {
      await holder.query('begin');
      await holder.query(
        `select 1 from gift_code_redemptions where code = 'LIVE1' and fid = '100000001' for update`,
      );
      const close = repo.closeCode('LIVE1', 'expired', NOW);
      await vi.waitFor(async () => expect(await waiting()).toBe(1));
      // Meanwhile u2 gets the recent codes: the backfill is done, or waits for the close.
      const backfill = repo.backfill(plus(NOW, -14 * DAY), NOW);
      await Promise.race([backfill, vi.waitFor(async () => expect(await waiting()).toBe(2))]);
      await holder.query('commit');
      await Promise.all([close, backfill]);
    } finally {
      holder.release();
    }
    expect((await rows()).filter(([code]) => code === 'LIVE1')).toEqual([['LIVE1', '100000001', 'skipped']]);
  });

  it('closes a code for everyone, skipping its pending rows', async () => {
    const { repo, member, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001', { farms: [{ fid: '200000001' }] });
    await repo.addCode('ELM2026', 'manual', null, NOW);
    await repo.activate('ELM2026', NOW);
    await repo.finishRow('ELM2026', '100000001', 'success', null, 1, NOW);
    await repo.closeCode('ELM2026', 'expired', NOW);
    expect((await repo.getCode('ELM2026'))?.status).toBe('expired');
    const [farm] = await db
      .select()
      .from(giftCodeRedemptions)
      .where(eq(giftCodeRedemptions.fid, '200000001'));
    expect(farm).toMatchObject({ status: 'skipped', lastError: 'code expired' });
    expect(await repo.nextDue(NOW)).toBeNull();
  });

  it("shows a user's last codes and erases their rows and their name on the codes they added", async () => {
    const { repo, member, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001', { farms: [{ fid: '200000001' }] });
    await member('u2', elm.id, '100000002');
    await member('u3', elm.id, '100000003', { on: false });
    expect([
      await repo.anyEnabled(testIdentity('u1')),
      await repo.anyEnabled(testIdentity('u3')),
      await repo.anyEnabled(testIdentity('nobody')),
    ]).toEqual([true, false, false]);
    for (let i = 1; i <= 6; i++) {
      await repo.addCode(`CODE${i}`, 'manual', i === 6 ? testIdentity('u1') : null, plus(NOW, i * MINUTE));
      await repo.activate(`CODE${i}`, NOW);
    }
    await repo.finishRow('CODE6', '100000001', 'success', null, 1, NOW);
    await repo.finishRow('CODE6', '200000001', 'already_claimed', null, 1, NOW);
    const recent = await repo.recentForUser(testIdentity('u1'), 5);
    expect(recent.map((c) => c.code)).toEqual(['CODE6', 'CODE5', 'CODE4', 'CODE3', 'CODE2']);
    expect(recent[0]?.counts).toEqual({ pending: 0, success: 1, already_claimed: 1, failed: 0, skipped: 0 });
    expect(recent[1]?.counts).toMatchObject({ pending: 2 });
    await repo.eraseUser(testIdentity('u1'));
    expect(await repo.recentForUser(testIdentity('u1'), 5)).toEqual([]);
    expect((await repo.recentForUser(testIdentity('u2'), 5)).length).toBe(5);
    expect((await db.select().from(giftCodes).where(eq(giftCodes.code, 'CODE6')))[0]?.addedBy).toBeNull();
  });
});
