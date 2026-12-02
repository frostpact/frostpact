import { and, eq, isNull } from 'drizzle-orm';
import type { Logger } from 'pino';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatAudit } from '../../../src/core/audit.ts';
import { auditLog, giftCodeRedemptions, giftCodes, jobs } from '../../../src/core/db/schema.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { GiftCodeService } from '../../../src/modules/giftcodes/giftCodeService.ts';
import { addedReply } from '../../../src/modules/giftcodes/handlers/giftcodes.ts';
import { MAX_NEW_CODES_PER_POLL } from '../../../src/modules/giftcodes/limits.ts';
import { REDEEM_JOB } from '../../../src/modules/giftcodes/redeemWorker.ts';
import { profileField } from '../../../src/modules/giftcodes/render.ts';
import { giftcodesStrings as s } from '../../../src/modules/giftcodes/strings.ts';
import { ReviewService } from '../../../src/modules/members/reviewService.ts';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { DAY, giftcodesEnv, MINUTE, NOW, plus } from '../helpers/giftcodesEnv.ts';
import { actorOf, moderatorOf } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function env() {
  const e = await giftcodesEnv(db);
  const service = new GiftCodeService(e.giftDeps());
  // As the module does: accounts the members module announces get the recent codes at once.
  e.accountEvents.onGiftcodesOn('giftcodes', () => service.accountsOn());
  return { ...e, service };
}

/** The Player IDs with a pending row, in order. */
const pendingFids = async () =>
  (
    await db
      .select({ fid: giftCodeRedemptions.fid })
      .from(giftCodeRedemptions)
      .where(eq(giftCodeRedemptions.status, 'pending'))
      .orderBy(giftCodeRedemptions.fid)
  ).map((r) => r.fid);

/** The queue job waiting to run. */
const queueJob = async () =>
  (
    await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.type, REDEEM_JOB), isNull(jobs.doneAt)))
  ).map((j) => ({
    runAt: j.runAt,
    dedupeKey: j.dedupeKey,
  }));

describe('GiftCodeService', () => {
  it('names an Admin without Discord in the answer to a second pause, never by the token', async () => {
    const { service, repo, memberOf, elm } = await env();
    const zoe = await portalPerson(db, 'zoe');
    await memberOf(zoe, elm.id, '100000009', { main: { nickname: 'Zoe' } });
    const admin: Actor = {
      identityId: zoe.id,
      discordUserId: null,
      isAdmin: true,
      isModerator: false,
      allianceId: null,
      level: 0,
    };
    await service.pause(admin);
    // The stored reason keeps the token: the panel names it with plainText.
    expect((await repo.queue()).pausedReason).toBe(`paused by <portal:${zoe.id}>`);
    const err = await service.pause(admin).catch((x: unknown) => x);
    expect((err as Error).message).toBe(s.alreadyPaused('paused by Zoe (portal)'));
  });

  it('adds a code from an R4 without Discord: the log has the identity, #bot-log the nickname', async () => {
    const { service, posted, memberOf, elm } = await env();
    const ivy = await portalPerson(db, 'ivy');
    await memberOf(ivy, elm.id, '100000010', { main: { nickname: 'Ivy' } });
    const r4: Actor = {
      identityId: ivy.id,
      discordUserId: null,
      isAdmin: false,
      isModerator: false,
      allianceId: elm.id,
      level: 4,
    };
    expect(await service.add(r4, 'IVYCODE1')).toMatchObject({ added: true });
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'giftcode.add'));
    expect(row?.actorId).toBe(ivy.id);
    expect(posted.at(-1)).toContain('by Ivy (portal)');
    expect(posted.at(-1)).not.toContain(ivy.id);
  });

  it('adds a code by hand for R4s, R5s and Admins, once, and starts the queue', async () => {
    const { service, repo, posted, elm } = await env();
    const r4 = actorOf(4, elm.id, 'r4');
    expect(await service.add(r4, ' VAX5g254j ')).toMatchObject({
      added: true,
      code: { code: 'VAX5g254j', source: 'manual', addedBy: testIdentity('r4'), status: 'validating' },
    });
    expect(posted.at(-1)).toBe(
      formatAudit({ actorId: testIdentity('r4'), action: 'giftcode.add', target: 'VAX5g254j' }, '<@r4>'),
    );
    expect(await queueJob()).toEqual([{ runAt: NOW, dedupeKey: REDEEM_JOB }]);
    expect(await service.add(actorOf(0, null, 'admin', true), 'VAX5g254j')).toMatchObject({ added: false });
    await expect(service.add(actorOf(1, elm.id, 'm1'), 'OTHER1')).rejects.toThrow(s.staffOnly);
    await expect(service.add(r4, 'not a code')).rejects.toThrow(s.invalidCode);
    expect(await repo.getCode('OTHER1')).toBeNull();
  });

  it('refuses a Moderator, and takes a code from the R4 of any alliance: codes are for everyone', async () => {
    const { service, repo, abc } = await env();
    await expect(service.add(moderatorOf('mod'), 'MODCODE1')).rejects.toThrow(s.staffOnly);
    expect(await repo.getCode('MODCODE1')).toBeNull();
    expect(await service.add(actorOf(4, abc.id, 'abc-r4'), 'ABC2026')).toMatchObject({
      added: true,
      code: { code: 'ABC2026', addedBy: testIdentity('abc-r4') },
    });
  });

  it('says in the answer to a new code and to Turn on that the queue is paused', async () => {
    const { service, member, elm } = await env();
    const admin = actorOf(0, null, 'admin', true);
    await member('u1', elm.id, '100000001', { on: false });
    expect(await service.add(admin, 'RUNNING1')).toMatchObject({ added: true, paused: false });
    expect(await service.setMine(testIdentity('u1'), true)).toEqual({ count: 1, paused: false });
    await service.pause(admin);
    expect(await service.add(admin, 'PAUSED1')).toMatchObject({ added: true, paused: true });
    expect(await service.setMine(testIdentity('u1'), true)).toEqual({ count: 1, paused: true });
    expect(await service.setMine(testIdentity('u1'), false)).toEqual({ count: 1, paused: false });
  });

  it('pauses and resumes the queue, for Admins only, and starts it again on resume', async () => {
    const { service, repo, posted, elm } = await env();
    const admin = actorOf(0, null, 'admin', true);
    await expect(service.pause(actorOf(5, elm.id, 'r5'))).rejects.toThrow(coreStrings.noPermission);
    await service.pause(admin);
    expect(await repo.queue()).toMatchObject({ paused: true, pausedReason: 'paused by <@admin>' });
    expect(posted.at(-1)).toContain('giftcode.pause');
    await expect(service.pause(admin)).rejects.toThrow(s.alreadyPaused('paused by <@admin>'));
    await expect(service.resume(actorOf(5, elm.id, 'r5'))).rejects.toThrow(coreStrings.noPermission);
    await service.resume(admin);
    expect((await repo.queue()).paused).toBe(false);
    expect(posted.at(-1)).toBe(
      formatAudit(
        { actorId: testIdentity('admin'), action: 'giftcode.resume', target: 'gift code queue' },
        '<@admin>',
      ),
    );
    expect(await queueJob()).toHaveLength(1);
    await expect(service.resume(admin)).rejects.toThrow(s.notPaused);
  });

  it('pauses with the note of the panel after the name, as plain text', async () => {
    const { service, repo, posted } = await env();
    const admin = actorOf(0, null, 'admin', true);
    await service.pause(admin, 'Waiting for the *reset*');
    const reason = 'paused by <@admin>: Waiting for the \\*reset\\*';
    expect(await repo.queue()).toMatchObject({ paused: true, pausedReason: reason });
    // The row has its author already: its reason is the note alone, not "paused by" again.
    expect(posted.at(-1)).toBe(
      formatAudit(
        {
          actorId: testIdentity('admin'),
          action: 'giftcode.pause',
          target: 'gift code queue',
          details: { reason: 'Waiting for the *reset*' },
        },
        '<@admin>',
      ),
    );
    await service.resume(admin);
    // No note (the slash command, a pause without one): the reason of before, and a row without one.
    await service.pause(admin, null);
    expect((await repo.queue()).pausedReason).toBe('paused by <@admin>');
    expect(posted.at(-1)).toBe(
      formatAudit(
        { actorId: testIdentity('admin'), action: 'giftcode.pause', target: 'gift code queue' },
        '<@admin>',
      ),
    );
  });

  it('turns gift codes on from the panel, and the codes of the last days start at once', async () => {
    const { service, repo, member, members, drain, elm } = await env();
    await member('u1', elm.id, '100000001');
    await repo.addCode('ELM2026', 'manual', null, NOW);
    await drain();
    expect((await repo.getCode('ELM2026'))?.status).toBe('completed');
    await member('u2', elm.id, '100000002', { on: false, farms: [{ fid: '200000002' }] });
    expect(await service.setMine(testIdentity('u2'), true)).toEqual({ count: 2, paused: false });
    expect((await repo.getCode('ELM2026'))?.status).toBe('active');
    expect(await pendingFids()).toEqual(['100000002', '200000002']);
    expect(await queueJob()).toHaveLength(1);
    expect(await service.setMine(testIdentity('u2'), false)).toEqual({ count: 2, paused: false });
    expect(service.backfillDays()).toBe(14);
    // Removed by the staff: gift codes stay off.
    await members.markLeft([testIdentity('u2')]);
    await expect(service.setMine(testIdentity('u2'), true)).rejects.toThrow(membersStrings.onlyMembers);
  });

  it('gives the recent codes at once to the accounts the members module announces, without waiting for the source', async () => {
    const { repo, member, members, accounts, provider, drain, clock, deps, gw, elm } = await env();
    await member('u1', elm.id, '100000001');
    await repo.addCode('ELM2026', 'manual', null, NOW);
    await drain();
    expect(await queueJob()).toEqual([]);
    // Approved.
    await members.submitRequest(testIdentity('u2'), elm.id, lookedUp('100000002'), NOW);
    gw.addMember('u2');
    await new ReviewService(deps).approve(actorOf(0, null, 'admin', true), testIdentity('u2'), 'R1', NOW);
    expect(await pendingFids()).toEqual(['100000002']);
    expect(await queueJob()).toEqual([{ runAt: clock.now, dedupeKey: REDEEM_JOB }]);
    // A farm added with gift codes on.
    provider.add({ fid: '200000002' });
    await accounts.addFarm(testIdentity('u2'), '200000002', NOW);
    expect(await pendingFids()).toEqual(['100000002', '200000002']);
    // /account giftcodes on.
    await member('u3', elm.id, '100000003', { on: false });
    await accounts.setGiftcodes(testIdentity('u3'), true);
    expect(await pendingFids()).toEqual(['100000002', '100000003', '200000002']);
    expect(await queueJob()).toHaveLength(1);
  });

  it('reads the source every 20 minutes: new codes once, and #bot-log after 20 minutes without answers', async () => {
    const { service, repo, source, posted, member, elm } = await env();
    source.result = { status: 'ok', codes: ['WOSNOV16', 'Frost2026'] };
    await service.poll(NOW);
    expect(await repo.getCode('WOSNOV16')).toMatchObject({
      source: 'auto',
      addedBy: null,
      status: 'validating',
    });
    expect(await repo.getCode('Frost2026')).toMatchObject({ source: 'auto' });
    expect(await queueJob()).toEqual([{ runAt: NOW, dedupeKey: REDEEM_JOB }]);
    await service.poll(plus(NOW, 20 * MINUTE));
    expect(source.calls).toBe(2);
    const before = posted.length;
    source.result = { status: 'unavailable', reason: 'HTTP 503' };
    await service.poll(plus(NOW, 40 * MINUTE));
    expect(posted).toHaveLength(before);
    await service.poll(plus(NOW, 60 * MINUTE));
    expect(posted.at(-1)).toBe(s.sourceDown('HTTP 503'));
    await service.poll(plus(NOW, 80 * MINUTE));
    expect(posted).toHaveLength(before + 1);
    expect((await repo.queue()).sourceFailures).toBe(3);
    source.result = { status: 'ok', codes: [] };
    await service.poll(plus(NOW, 100 * MINUTE));
    expect((await repo.queue()).sourceFailures).toBe(0);
    // A member approved with gift codes on since the last poll gets the active codes at the next one.
    await repo.activate('WOSNOV16', NOW);
    await member('u1', elm.id, '100000001');
    await service.poll(plus(NOW, DAY));
    expect(await repo.counts('WOSNOV16')).toMatchObject({ pending: 1 });
  });

  it('adds at most 10 new codes per read of the source, and the others at the next reads', async () => {
    const { repo, source, giftDeps } = await env();
    const info = vi.fn();
    const logger = { debug: vi.fn(), info, warn: vi.fn(), error: vi.fn() } as unknown as Logger;
    const service = new GiftCodeService(giftDeps({ logger }));
    await repo.addCode('KNOWN1', 'manual', testIdentity('r4'), NOW);
    const fresh = Array.from({ length: 13 }, (_, i) => `FRESH${100 + i}`);
    // A code already known does not count: the source lists it first.
    source.result = { status: 'ok', codes: ['KNOWN1', ...fresh] };
    await service.poll(NOW);
    const known = async () => (await db.select({ code: giftCodes.code }).from(giftCodes)).length;
    expect(MAX_NEW_CODES_PER_POLL).toBe(10);
    expect(await known()).toBe(1 + 10);
    expect(await repo.getCode('FRESH109')).toMatchObject({ source: 'auto' });
    expect(await repo.getCode('FRESH110')).toBeNull();
    expect(info.mock.calls).toEqual([
      [{ added: 10 }, 'new gift codes from the source'],
      [
        { added: 10, unread: 3 },
        'gift code source: more new codes than one read adds, the rest at the next reads',
      ],
    ]);
    info.mockClear();
    await service.poll(plus(NOW, 20 * MINUTE));
    expect(await known()).toBe(1 + 13);
    expect(info.mock.calls).toEqual([[{ added: 3 }, 'new gift codes from the source']]);
  });

  it('counts only the new codes left for the next reads in the log line of the cap', async () => {
    const { repo, source, giftDeps } = await env();
    const info = vi.fn();
    const logger = { debug: vi.fn(), info, warn: vi.fn(), error: vi.fn() } as unknown as Logger;
    const service = new GiftCodeService(giftDeps({ logger }));
    await repo.addCode('KNOWN1', 'manual', testIdentity('r4'), NOW);
    await repo.addCode('KNOWN2', 'manual', testIdentity('r4'), NOW);
    const fresh = Array.from({ length: 12 }, (_, i) => `FRESH${100 + i}`);
    // After the tenth new code the source lists two known codes and two new ones.
    source.result = { status: 'ok', codes: [...fresh.slice(0, 10), 'KNOWN1', 'known2', ...fresh.slice(10)] };
    await service.poll(NOW);
    expect(info.mock.calls).toEqual([
      [{ added: 10 }, 'new gift codes from the source'],
      [
        { added: 10, unread: 2 },
        'gift code source: more new codes than one read adds, the rest at the next reads',
      ],
    ]);
    // Only known codes after the tenth new one: no line about the rest.
    info.mockClear();
    const more = Array.from({ length: 10 }, (_, i) => `MORE${100 + i}`);
    source.result = { status: 'ok', codes: [...more, 'KNOWN1', 'FRESH100'] };
    await service.poll(plus(NOW, 20 * MINUTE));
    expect(info.mock.calls).toEqual([[{ added: 10 }, 'new gift codes from the source']]);
  });

  it('shows the last codes in /profile and erases the rows with Delete my data', async () => {
    const { service, repo, member, drain, userData, logger, elm } = await env();
    userData.onErase('giftcodes', (identityId) => service.eraseUser(identityId));
    await member('u1', elm.id, '100000001');
    await member('u2', elm.id, '100000002', { on: false });
    await repo.addCode('ELM2026', 'manual', testIdentity('u1'), NOW);
    await drain();
    const success = { pending: 0, success: 1, already_claimed: 0, failed: 0, skipped: 0 };
    expect(await service.profile(testIdentity('u1'))).toEqual(
      profileField([{ code: 'ELM2026', counts: success }], true),
    );
    expect(await service.profile(testIdentity('u2'))).toEqual(profileField([], false));
    expect(await userData.erase(testIdentity('u1'), logger)).toEqual([]);
    expect(await service.profile(testIdentity('u1'))).toEqual(profileField([], true));
    expect((await repo.getCode('ELM2026'))?.addedBy).toBeNull();
  });
});

describe('GiftCodeService without GIFTCODE_SIGN_KEY', () => {
  async function postOnly() {
    const e = await giftcodesEnv(db);
    const service = new GiftCodeService(e.giftDeps({ redeemer: null }));
    e.accountEvents.onGiftcodesOn('giftcodes', () => service.accountsOn());
    return { ...e, service };
  }

  it('posts every new code of the source once in #gift-codes, with the credit, and redeems nothing', async () => {
    const { service, repo, source, member, giftMessages, elm } = await postOnly();
    await member('u1', elm.id, '100000001');
    source.result = { status: 'ok', codes: ['WOSNOV16', 'Frost2026'] };
    await service.poll(NOW);
    await service.poll(plus(NOW, 20 * MINUTE));
    expect(service.redeems()).toBe(false);
    expect(giftMessages()).toEqual([
      `${s.posted('WOSNOV16')}\n-# ${s.credit}`,
      `${s.posted('Frost2026')}\n-# ${s.credit}`,
    ]);
    expect((await repo.getCode('WOSNOV16'))?.progressMessageId).not.toBeNull();
    expect(await db.$count(giftCodeRedemptions)).toBe(0);
    expect(await queueJob()).toEqual([]);
  });

  it('posts a code added by hand and answers that it was posted', async () => {
    const { service, giftMessages, elm } = await postOnly();
    const result = await service.add(actorOf(4, elm.id, 'r4'), 'VAX5g254j');
    expect(result).toMatchObject({ added: true, paused: false });
    expect(addedReply(result, service.redeems())).toBe(s.codePosted('VAX5g254j'));
    expect(giftMessages()).toEqual([s.posted('VAX5g254j')]);
    expect(await queueJob()).toEqual([]);
  });

  it('refuses Turn on and Turn off, and gives no codes to the accounts turned on', async () => {
    const { service, repo, member, accounts, elm } = await postOnly();
    await member('u1', elm.id, '100000001', { on: false });
    await repo.addCode('VAX5g254j', 'manual', null, NOW);
    await repo.activate('VAX5g254j', NOW);
    for (const on of [true, false]) {
      await expect(service.setMine(testIdentity('u1'), on)).rejects.toThrow(
        membersStrings.giftcodesNotConfigured,
      );
    }
    // /account giftcodes turned on through the members module: the announcement reaches accountsOn, no rows.
    await accounts.setGiftcodes(testIdentity('u1'), true);
    expect(await db.$count(giftCodeRedemptions)).toBe(0);
    expect(await queueJob()).toEqual([]);
  });
});
