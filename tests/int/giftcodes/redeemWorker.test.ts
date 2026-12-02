import { eq } from 'drizzle-orm';
import type { Logger } from 'pino';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatAudit } from '../../../src/core/audit.ts';
import { alliances, auditLog, giftCodeRedemptions } from '../../../src/core/db/schema.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import { RedeemWorker } from '../../../src/modules/giftcodes/redeemWorker.ts';
import { progressMessage } from '../../../src/modules/giftcodes/render.ts';
import { giftcodesStrings as s } from '../../../src/modules/giftcodes/strings.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { DAY, giftcodesEnv, NOW, plus } from '../helpers/giftcodesEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const none = { pending: 0, success: 0, already_claimed: 0, failed: 0, skipped: 0 };
const rowOf = async (fid: string) =>
  (await db.select().from(giftCodeRedemptions).where(eq(giftCodeRedemptions.fid, fid)))[0];

describe('RedeemWorker', () => {
  it('tries a new code on the canary, then redeems it for every account with gift codes on, one at a time', async () => {
    const { repo, member, redeemer, drain, giftDeps, clock, giftMessages, elm, abc } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001', { farms: [{ fid: '200000001' }] });
    await member('u2', abc.id, '100000002');
    await member('u3', elm.id, '100000003', { on: false });
    await repo.addCode('ELM2026', 'manual', testIdentity('r4'), NOW);
    const at: number[] = [];
    redeemer.answer = (req) => {
      at.push(clock.now.getTime() - NOW.getTime());
      return req.fid === '200000001' ? { kind: 'already_claimed' } : { kind: 'success' };
    };
    await drain(new RedeemWorker(giftDeps({ canaryFid: '100000002' })));
    // The canary first and only once, then main accounts before farms, GIFTCODE_DELAY_MS apart.
    expect(redeemer.requests()).toEqual(['ELM2026 100000002', 'ELM2026 100000001', 'ELM2026 200000001']);
    expect(redeemer.calls[0]).toEqual({ fid: '100000002', kid: 1234, code: 'ELM2026' });
    expect(at).toEqual([0, 2000, 4000]);
    expect(await repo.getCode('ELM2026')).toMatchObject({ status: 'completed', validatedAt: NOW });
    const counts = { ...none, success: 2, already_claimed: 1 };
    expect(await repo.counts('ELM2026')).toEqual(counts);
    // One message in #gift-codes, edited at the end.
    expect(giftMessages()).toEqual([
      progressMessage({ code: 'ELM2026', status: 'completed', source: 'manual' }, counts).content,
    ]);
  });

  it('spends one request on an invalid code, the canary one', async () => {
    const { repo, member, redeemer, drain, giftDeps, giftMessages, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001');
    await member('u2', elm.id, '100000002');
    await repo.addCode('NOPE123', 'manual', null, NOW);
    redeemer.answer = () => ({ kind: 'invalid_code' });
    const debug = vi.fn();
    const logger = { debug, info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;
    expect(await drain(new RedeemWorker(giftDeps({ logger })))).toBe(1);
    expect(redeemer.requests()).toEqual(['NOPE123 100000001']);
    // Every request leaves a debug line: the end-to-end check counts them in the log.
    expect(debug.mock.calls).toEqual([
      [{ code: 'NOPE123', fid: '100000001', canary: true, result: 'invalid_code' }, 'gift code request'],
    ]);
    expect((await repo.getCode('NOPE123'))?.status).toBe('invalid');
    expect(await repo.counts('NOPE123')).toEqual(none);
    expect(giftMessages()).toEqual([s.rejected('NOPE123', 'invalid')]);
    await drain();
    expect(redeemer.calls).toHaveLength(1);
  });

  it('goes on after a restart in the middle of the queue, and the counts match the rows', async () => {
    const { repo, member, redeemer, drain, giftDeps, giftMessages, elm } = await giftcodesEnv(db);
    for (let i = 1; i <= 8; i++) await member(`u${i}`, elm.id, `10000000${i}`);
    await repo.addCode('ELM2026', 'manual', null, NOW);
    // One run stops starting requests after RUN_BUDGET_MS and asks to run again.
    expect(await new RedeemWorker(giftDeps()).run()).toEqual({ runAgainAt: plus(NOW, 10_000) });
    expect(redeemer.calls).toHaveLength(5);
    // The bot restarts: a new worker goes on from the rows in the database.
    await drain(new RedeemWorker(giftDeps()));
    expect(redeemer.calls).toHaveLength(8);
    expect(new Set(redeemer.requests()).size).toBe(8);
    const counts = { ...none, success: 8 };
    expect(await repo.counts('ELM2026')).toEqual(counts);
    expect(giftMessages()).toEqual([
      progressMessage({ code: 'ELM2026', status: 'completed', source: 'manual' }, counts).content,
    ]);
  });

  it('gives a code to a member who turns gift codes on later, within GIFTCODE_BACKFILL_DAYS', async () => {
    const { repo, member, redeemer, drain, clock, giftMessages, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001');
    await repo.addCode('ELM2026', 'auto', null, NOW);
    await drain();
    expect((await repo.getCode('ELM2026'))?.status).toBe('completed');
    clock.now = plus(NOW, 3 * DAY);
    await member('late', elm.id, '100000002');
    await drain();
    expect(redeemer.requests()).toEqual(['ELM2026 100000001', 'ELM2026 100000002']);
    const counts = { ...none, success: 2 };
    expect(await repo.counts('ELM2026')).toEqual(counts);
    expect((await repo.getCode('ELM2026'))?.status).toBe('completed');
    expect(giftMessages()).toEqual([
      progressMessage({ code: 'ELM2026', status: 'completed', source: 'auto' }, counts).content,
    ]);
    // Older than GIFTCODE_BACKFILL_DAYS (14): no more.
    clock.now = plus(NOW, 15 * DAY);
    await member('later', elm.id, '100000003');
    await drain();
    expect(redeemer.calls).toHaveLength(2);
  });

  it('waits a minute on 40019, and holds the whole queue on server trouble: 30 s, then 60 s', async () => {
    const { repo, member, redeemer, giftDeps, clock, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001');
    await member('u2', elm.id, '100000002');
    await repo.addCode('ELM2026', 'manual', null, NOW);
    redeemer.answer = (_req, n) => (n === 2 ? { kind: 'too_frequent' } : { kind: 'success' });
    const worker = new RedeemWorker(giftDeps());
    expect(await worker.run()).toEqual({ runAgainAt: plus(NOW, 2000 + 60_000) });
    expect(await rowOf('100000002')).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: 'too frequent',
    });
    clock.now = plus(NOW, 62_000);
    expect(await worker.run()).toBeUndefined();
    expect(await rowOf('100000002')).toMatchObject({ status: 'success', attempts: 2, lastError: null });
    // HTTP 503 every time: the whole queue waits 30 s, then 60 s; at the 3rd attempt it pauses (next test).
    await repo.addCode('SECOND', 'manual', null, clock.now);
    await repo.activate('SECOND', clock.now);
    const start = clock.now.getTime();
    const at: number[] = [];
    redeemer.answer = (req) => {
      at.push(clock.now.getTime() - start);
      return req.fid === '100000001' ? { kind: 'unavailable', reason: 'HTTP 503' } : { kind: 'success' };
    };
    const runs: (Date | undefined)[] = [];
    for (let i = 0; i < 3; i++) {
      const outcome = await worker.run();
      runs.push(outcome?.runAgainAt);
      if (outcome?.runAgainAt) clock.now = outcome.runAgainAt;
    }
    expect(at).toEqual([0, 30_000, 90_000]);
    expect(runs.map((r) => (r ? r.getTime() - start : null))).toEqual([30_000, 90_000, null]);
    expect((await repo.queue()).paused).toBe(true);
    expect(await repo.counts('SECOND')).toEqual({ ...none, pending: 2 });
  });

  it('pauses instead of failing the account when the service is unavailable at the 3rd attempt, and goes on after resume', async () => {
    const { repo, member, redeemer, drain, giftDeps, posted, clock, elm } = await giftcodesEnv(db);
    for (let i = 1; i <= 3; i++) await member(`u${i}`, elm.id, `10000000${i}`);
    await repo.addCode('ELM2026', 'manual', null, NOW);
    await repo.activate('ELM2026', NOW);
    redeemer.answer = () => ({ kind: 'unavailable', reason: 'HTTP 503' });
    const warn = vi.fn();
    const logger = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() } as unknown as Logger;
    const worker = new RedeemWorker(giftDeps({ logger }));
    await drain(worker);
    expect(redeemer.requests()).toEqual(['ELM2026 100000001', 'ELM2026 100000001', 'ELM2026 100000001']);
    const reason = s.pauseUnavailable('HTTP 503');
    expect(await repo.queue()).toMatchObject({ paused: true, pausedReason: reason });
    expect(warn.mock.calls).toEqual([[{ reason }, 'gift code queue paused']]);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'giftcode.pause'))).toMatchObject([
      { actorId: null, target: 'gift code queue', details: { reason } },
    ]);
    expect(posted.filter((p) => p.includes('giftcode.pause'))).toEqual([
      formatAudit(
        { actorId: null, action: 'giftcode.pause', target: 'gift code queue', details: { reason } },
        'system',
      ),
    ]);
    // No account is lost: the row keeps its first two attempts and stays pending, like the others.
    expect(await rowOf('100000001')).toMatchObject({ status: 'pending', attempts: 2, lastError: 'HTTP 503' });
    expect(await repo.counts('ELM2026')).toEqual({ ...none, pending: 3 });
    // It never resumes by itself.
    clock.now = plus(clock.now, DAY);
    await drain(worker);
    expect(redeemer.calls).toHaveLength(3);
    // Resumed too early: a resume is a fresh start, the account gets 3 new attempts and the queue pauses again.
    await repo.resume();
    expect(await rowOf('100000001')).toMatchObject({ status: 'pending', attempts: 0 });
    await drain(worker);
    expect(redeemer.calls).toHaveLength(6);
    expect(await repo.queue()).toMatchObject({ paused: true, pausedReason: reason });
    expect(await rowOf('100000001')).toMatchObject({ status: 'pending', attempts: 2 });
    // Resumed when the service is back: that account, then the others.
    await repo.resume();
    redeemer.answer = () => ({ kind: 'success' });
    await drain(worker);
    expect(redeemer.requests().slice(6)).toEqual([
      'ELM2026 100000001',
      'ELM2026 100000002',
      'ELM2026 100000003',
    ]);
    expect(await rowOf('100000001')).toMatchObject({ status: 'success', attempts: 1, lastError: null });
    expect(await repo.counts('ELM2026')).toEqual({ ...none, success: 3 });
    expect((await repo.getCode('ELM2026'))?.status).toBe('completed');
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('skips accounts the code is not for, fails a wrong state and tells the owner, skips farms with no state', async () => {
    const { repo, member, redeemer, drain, gw, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001', {
      farms: [
        { fid: '200000001', kid: null },
        { fid: '200000002', kid: 5678 },
      ],
    });
    await member('u2', elm.id, '100000002');
    await repo.addCode('ELM2026', 'manual', null, NOW);
    redeemer.answer = (req) => {
      if (req.fid === '100000002') return { kind: 'not_eligible', reason: 'furnace level too low' };
      if (req.fid === '200000002') return { kind: 'wrong_state' };
      return { kind: 'success' };
    };
    await drain();
    expect(redeemer.requests()).toEqual(['ELM2026 100000001', 'ELM2026 100000002', 'ELM2026 200000002']);
    expect(await rowOf('100000002')).toMatchObject({ status: 'skipped', lastError: 'furnace level too low' });
    expect(await rowOf('200000001')).toMatchObject({
      status: 'skipped',
      lastError: 'state unknown',
      attempts: 0,
    });
    expect(await rowOf('200000002')).toMatchObject({
      status: 'failed',
      lastError: 'wrong state',
      attempts: 1,
    });
    expect(gw.dms.map((d) => [d.userId, d.payload.content])).toEqual([
      ['u1', s.dmNoState('ELM2026', 'Chief001', '200000001')],
      ['u1', s.dmWrongState('ELM2026', 'Chief002', '200000002', 5678)],
    ]);
    expect((await repo.getCode('ELM2026'))?.status).toBe('completed');
  });

  it('closes an account with no state as before but sends no DM to a member without Discord', async () => {
    const { repo, member, memberOf, drain, gw, elm } = await giftcodesEnv(db);
    const ana = await portalPerson(db, 'ana');
    // A farm with no state: it has no alliance state to fall back on.
    await memberOf(ana, elm.id, '100000001', { farms: [{ fid: '200000001', kid: null }] });
    await member('u2', elm.id, '100000002', { farms: [{ fid: '200000002', kid: null }] });
    await repo.addCode('ELM2026', 'manual', null, NOW);
    await drain();
    // The same outcome for both: closed as no state.
    expect(await rowOf('200000001')).toMatchObject({ status: 'skipped', lastError: 'state unknown' });
    expect(await rowOf('200000002')).toMatchObject({ status: 'skipped', lastError: 'state unknown' });
    // The person with Discord is told; the portal member is not reached on Discord at all.
    expect(gw.dms.map((d) => [d.userId, d.payload.content])).toEqual([
      ['u2', s.dmNoState('ELM2026', 'Chief002', '200000002')],
    ]);
    expect(JSON.stringify(gw.dms)).not.toContain(ana.id);
  });

  it('fails a wrong state of a member without Discord and sends no DM', async () => {
    const { repo, memberOf, redeemer, drain, gw, elm } = await giftcodesEnv(db);
    const ana = await portalPerson(db, 'ana');
    await memberOf(ana, elm.id, '100000001', { farms: [{ fid: '200000002', kid: 5678 }] });
    await repo.addCode('ELM2026', 'manual', null, NOW);
    redeemer.answer = (req) => (req.fid === '200000002' ? { kind: 'wrong_state' } : { kind: 'success' });
    // Not even tried: the fake would answer false to a DM without a user, and record nothing.
    const sendDm = vi.spyOn(gw, 'sendDm');
    await drain();
    expect(await rowOf('200000002')).toMatchObject({
      status: 'failed',
      lastError: 'wrong state',
      attempts: 1,
    });
    expect(sendDm).not.toHaveBeenCalled();
    expect(gw.dms).toEqual([]);
  });

  it('stops a code for everyone when the game says it expired midway', async () => {
    const { repo, member, redeemer, drain, giftMessages, elm } = await giftcodesEnv(db);
    for (let i = 1; i <= 3; i++) await member(`u${i}`, elm.id, `10000000${i}`);
    await repo.addCode('ELM2026', 'manual', null, NOW);
    redeemer.answer = (_req, n) => (n === 2 ? { kind: 'expired' } : { kind: 'success' });
    await drain();
    expect(redeemer.calls).toHaveLength(2);
    expect((await repo.getCode('ELM2026'))?.status).toBe('expired');
    const counts = { ...none, success: 1, skipped: 2 };
    expect(await repo.counts('ELM2026')).toEqual(counts);
    expect(await rowOf('100000003')).toMatchObject({ status: 'skipped', lastError: 'code expired' });
    expect(giftMessages()).toEqual([
      progressMessage({ code: 'ELM2026', status: 'expired', source: 'manual' }, counts).content,
    ]);
  });

  it('pauses on a block and after 10 unknown answers in a row, and says so in #bot-log', async () => {
    const { repo, member, redeemer, drain, posted, elm } = await giftcodesEnv(db);
    for (let i = 10; i < 22; i++) await member(`u${i}`, elm.id, `1000000${i}`);
    await repo.addCode('ELM2026', 'manual', null, NOW);
    redeemer.answer = () => ({ kind: 'blocked', reason: 'HTTP 403' });
    expect(await drain()).toBe(1);
    const blocked = s.pauseBlocked('HTTP 403');
    expect(await repo.queue()).toMatchObject({ paused: true, pausedReason: blocked, pausedAt: NOW });
    expect(posted.at(-1)).toBe(
      formatAudit(
        { actorId: null, action: 'giftcode.pause', target: 'gift code queue', details: { reason: blocked } },
        'system',
      ),
    );
    expect(await repo.getCode('ELM2026')).toMatchObject({ status: 'validating', attempts: 0 });
    // Paused: no request until an Admin resumes.
    await drain();
    expect(redeemer.calls).toHaveLength(1);
    await repo.resume();
    redeemer.answer = (_req, n) =>
      n === 2 ? { kind: 'success' } : { kind: 'unknown', detail: 'err_code 40099: NEW.' };
    await drain();
    // The canary, then 10 unknown answers.
    expect(redeemer.calls).toHaveLength(12);
    expect(await repo.queue()).toMatchObject({
      paused: true,
      pausedReason: s.pauseUnknown('err_code 40099: NEW.'),
      unknownStreak: 10,
    });
  });

  it('pauses on a block on any account, keeps its row pending and never resumes by itself', async () => {
    const { repo, member, redeemer, drain, posted, clock, elm } = await giftcodesEnv(db);
    for (let i = 1; i <= 3; i++) await member(`u${i}`, elm.id, `10000000${i}`);
    await repo.addCode('ELM2026', 'manual', null, NOW);
    const check = 'the answer asks for a check: <html><body>Verify you are human</body></html>';
    redeemer.answer = (req) =>
      req.fid === '100000002' ? { kind: 'blocked', reason: check } : { kind: 'success' };
    await drain();
    // The canary said yes, then the first account of the queue got the check.
    expect(redeemer.requests()).toEqual(['ELM2026 100000001', 'ELM2026 100000002']);
    const reason = s.pauseBlocked(check);
    expect(await repo.queue()).toMatchObject({ paused: true, pausedReason: reason });
    expect(await rowOf('100000002')).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
    expect(await rowOf('100000003')).toMatchObject({ status: 'pending', attempts: 0 });
    // A day later, with the queue job run again: no request, still paused, still one notice.
    clock.now = plus(NOW, DAY);
    await drain();
    expect(redeemer.calls).toHaveLength(2);
    expect((await repo.queue()).paused).toBe(true);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'giftcode.pause'))).toMatchObject([
      { actorId: null, target: 'gift code queue', details: { reason } },
    ]);
    expect(posted.filter((p) => p.includes('giftcode.pause'))).toHaveLength(1);
  });

  it('drops without a request the rows of accounts that turned gift codes off or left', async () => {
    const { repo, member, members, redeemer, drain, accounts, elm } = await giftcodesEnv(db);
    for (let i = 1; i <= 3; i++) await member(`u${i}`, elm.id, `10000000${i}`);
    await repo.addCode('ELM2026', 'manual', null, NOW);
    expect(await repo.activate('ELM2026', NOW)).toBe(3);
    await accounts.setGiftcodes(testIdentity('u2'), false);
    await members.markLeft([testIdentity('u3')]);
    await drain();
    expect(redeemer.requests()).toEqual(['ELM2026 100000001']);
    expect(await repo.counts('ELM2026')).toEqual({ ...none, success: 1 });
    expect((await repo.getCode('ELM2026'))?.status).toBe('completed');
  });

  it('waits without a canary, and pauses when the canary is in the wrong state or has none', async () => {
    const { repo, member, redeemer, drain, giftDeps, accounts, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001', { on: false });
    await repo.addCode('ELM2026', 'manual', null, NOW);
    // Nobody turned gift codes on: the code waits, with no request.
    expect(await drain()).toBe(1);
    expect(redeemer.calls).toEqual([]);
    expect((await repo.getCode('ELM2026'))?.status).toBe('validating');
    await accounts.setGiftcodes(testIdentity('u1'), true);
    // A configured canary that is not registered uses the state of the main alliance.
    const canary = new RedeemWorker(giftDeps({ canaryFid: '409449988' }));
    redeemer.answer = () => ({ kind: 'wrong_state' });
    await drain(canary);
    expect(redeemer.calls).toEqual([{ fid: '409449988', kid: 1234, code: 'ELM2026' }]);
    expect(await repo.queue()).toMatchObject({
      paused: true,
      pausedReason: s.pauseCanaryState('409449988', 1234),
    });
    // Without a main alliance its state is unknown: the queue pauses without a request.
    await repo.resume();
    await db.update(alliances).set({ kind: 'sister' }).where(eq(alliances.id, elm.id));
    await drain(canary);
    expect(redeemer.calls).toHaveLength(1);
    expect(await repo.queue()).toMatchObject({
      paused: true,
      pausedReason: s.pauseCanaryNoState('409449988'),
    });
  });

  it('pauses without a request when the canary is registered without a state', async () => {
    const { repo, member, redeemer, drain, giftDeps, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001', { farms: [{ fid: '200000001', kid: null }] });
    await repo.addCode('ELM2026', 'manual', null, NOW);
    // The canary is a registered farm with no state: not the state of the main alliance.
    await drain(new RedeemWorker(giftDeps({ canaryFid: '200000001' })));
    expect(redeemer.calls).toEqual([]);
    expect(await repo.queue()).toMatchObject({
      paused: true,
      pausedReason: s.pauseCanaryNoState('200000001'),
    });
    expect((await repo.getCode('ELM2026'))?.status).toBe('validating');
  });

  it('ends its run before the next request once the bot is stopping, and asks to run again', async () => {
    const { repo, member, redeemer, giftDeps, clock, logger, elm } = await giftcodesEnv(db);
    for (let i = 1; i <= 3; i++) await member(`u${i}`, elm.id, `10000000${i}`);
    await repo.addCode('ELM2026', 'manual', null, NOW);
    const scheduler = new Scheduler(db, logger);
    // The bot starts stopping while the second request is out.
    redeemer.answer = (_req, n) => {
      if (n === 2) void scheduler.stop();
      return { kind: 'success' };
    };
    const outcome = await new RedeemWorker(giftDeps({ scheduler })).run();
    expect(redeemer.requests()).toEqual(['ELM2026 100000001', 'ELM2026 100000002']);
    expect(outcome).toEqual({ runAgainAt: clock.now });
    expect(await repo.counts('ELM2026')).toEqual({ ...none, success: 2, pending: 1 });
  });

  it('updates the progress message every 25 accounts and at the end', async () => {
    const { repo, member, drain, gw, giftMessages, elm } = await giftcodesEnv(db);
    for (let i = 10; i < 36; i++) await member(`u${i}`, elm.id, `1000000${i}`);
    await repo.addCode('ELM2026', 'manual', null, NOW);
    const edits: string[] = [];
    const edit = gw.editMessage.bind(gw);
    gw.editMessage = async (channelId, messageId, payload) => {
      edits.push(payload.content ?? '');
      return edit(channelId, messageId, payload);
    };
    await drain();
    // Posted when the canary answered, edited after 25 accounts and when the code is done.
    expect(edits.map((e) => e.split('\n')[1])).toEqual([
      s.countsLine(25, 0, 0, 0),
      s.countsLine(26, 0, 0, 0),
    ]);
    expect(giftMessages()).toHaveLength(1);
    expect(giftMessages()[0]).toContain(s.progressHeader('ELM2026', 'completed', 26));
  });

  it('goes on redeeming when Discord fails the post of a progress message, and never posts it twice', async () => {
    const { repo, member, redeemer, drain, giftDeps, gw, giftMessages, elm } = await giftcodesEnv(db);
    for (let i = 1; i <= 3; i++) await member(`u${i}`, elm.id, `10000000${i}`);
    await repo.addCode('ELM2026', 'manual', null, NOW);
    await repo.addCode('SECOND', 'manual', null, NOW);
    // The first call fails: the post after the canary of ELM2026.
    gw.failOn = 'sendMessage';
    const warn = vi.fn();
    const logger = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() } as unknown as Logger;
    await drain(new RedeemWorker(giftDeps({ logger })));
    expect(gw.failOn).toBeNull();
    expect(warn.mock.calls.map(([, msg]) => msg)).toEqual(['gift code progress message failed']);
    // Every account got both codes, the ones after the failure too.
    expect(redeemer.requests()).toEqual([
      'ELM2026 100000001',
      'SECOND 100000001',
      'ELM2026 100000002',
      'ELM2026 100000003',
      'SECOND 100000002',
      'SECOND 100000003',
    ]);
    for (const code of ['ELM2026', 'SECOND']) {
      expect((await repo.getCode(code))?.status).toBe('completed');
      expect(await repo.counts(code)).toEqual({ ...none, success: 3 });
    }
    // One message per code: the failed post was not tried again, the one at the end went out.
    expect(giftMessages()).toHaveLength(2);
  });

  it('tries the last edit of the progress message once more when Discord fails it', async () => {
    const { repo, member, drain, giftDeps, gw, giftMessages, elm } = await giftcodesEnv(db);
    for (let i = 1; i <= 3; i++) await member(`u${i}`, elm.id, `10000000${i}`);
    await repo.addCode('ELM2026', 'manual', null, NOW);
    // The first edit fails: the one with the final counts, when ELM2026 is done.
    gw.failOn = 'editMessage';
    const warn = vi.fn();
    const logger = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() } as unknown as Logger;
    await drain(new RedeemWorker(giftDeps({ logger })));
    expect(gw.failOn).toBeNull();
    expect(giftMessages()).toEqual([
      progressMessage({ code: 'ELM2026', status: 'completed', source: 'manual' }, { ...none, success: 3 })
        .content,
    ]);
    expect(warn.mock.calls.map(([, msg]) => msg)).toEqual([
      'gift code progress edit failed, trying once more',
    ]);
  });

  it('tries a failed last edit only once more, and does not post the message again', async () => {
    const { repo, member, drain, giftDeps, gw, giftMessages, elm } = await giftcodesEnv(db);
    for (let i = 1; i <= 3; i++) await member(`u${i}`, elm.id, `10000000${i}`);
    await repo.addCode('ELM2026', 'manual', null, NOW);
    let edits = 0;
    gw.editMessage = async () => {
      edits++;
      throw new Error('Discord down');
    };
    const warn = vi.fn();
    const logger = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() } as unknown as Logger;
    await drain(new RedeemWorker(giftDeps({ logger })));
    expect(edits).toBe(2);
    expect(giftMessages()).toHaveLength(1);
    expect(warn.mock.calls.map(([, msg]) => msg)).toEqual([
      'gift code progress edit failed, trying once more',
      'gift code progress message failed',
    ]);
  });

  it('ends at once without GIFTCODE_SIGN_KEY: no request, no row', async () => {
    const { repo, member, giftDeps, redeemer, elm } = await giftcodesEnv(db);
    await member('u1', elm.id, '100000001');
    await repo.addCode('VAX5g254j', 'manual', null, NOW);
    expect(await new RedeemWorker(giftDeps({ redeemer: null })).run()).toBeUndefined();
    expect(redeemer.calls).toEqual([]);
    expect((await repo.getCode('VAX5g254j'))?.status).toBe('validating');
    expect(await db.$count(giftCodeRedemptions)).toBe(0);
  });
});
