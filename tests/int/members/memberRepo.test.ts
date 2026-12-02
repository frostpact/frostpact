import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { MemberRepo } from '../../../src/modules/members/memberRepo.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import { AllianceRepo } from '../../../src/modules/structure/allianceRepo.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const t0 = new Date('2026-11-15T10:00:00Z');
const HOUR = 3_600_000;

async function env() {
  const alliances = new AllianceRepo(db);
  const elm = await alliances.create({ tag: 'ELM', name: 'ELM', kind: 'main', kid: 1234 });
  const abc = await alliances.create({ tag: 'ABC', name: 'ABC', kind: 'academy', kid: 1234 });
  return { repo: new MemberRepo(db), elm, abc };
}

describe('MemberRepo', () => {
  it('stores a request as pending with its main account', async () => {
    const { repo, elm } = await env();
    expect(await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0)).toEqual({
      identityId: testIdentity('u1'),
      discordUserId: 'u1',
      allianceId: elm.id,
      rank: 'R1',
      status: 'pending',
      reviewMessageId: null,
      requestedAt: t0,
      approvedBy: null,
      approvedAt: null,
      rejectedReason: null,
      rejectedAt: null,
      previouslyApproved: false,
    });
    expect(await repo.accounts(testIdentity('u1'))).toEqual([
      {
        ...lookedUp('100000001'),
        identityId: testIdentity('u1'),
        kind: 'main',
        allianceMismatchDays: 0,
        lastSyncedAt: t0,
        giftcodesEnabled: true,
      },
    ]);
    await repo.setReviewMessage(testIdentity('u1'), 'msg-1');
    expect((await repo.get(testIdentity('u1')))?.reviewMessageId).toBe('msg-1');
  });

  it('replaces the main account on a new request and remembers a past approval', async () => {
    const { repo, elm, abc } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await repo.approve(testIdentity('u1'), 'R3', testIdentity('staff'), t0);
    await repo.markLeft([testIdentity('u1')]);
    expect(await repo.submitRequest(testIdentity('u1'), abc.id, lookedUp('100000002'), t0)).toMatchObject({
      status: 'pending',
      allianceId: abc.id,
      rank: 'R1',
      approvedAt: null,
      previouslyApproved: true,
    });
    expect((await repo.accounts(testIdentity('u1'))).map((a) => [a.fid, a.kind])).toEqual([
      ['100000002', 'main'],
    ]);
  });

  it('never turns an approved member back into a request', async () => {
    const { repo, elm, abc } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await repo.approve(testIdentity('u1'), 'R3', testIdentity('staff'), t0);
    await expect(repo.submitRequest(testIdentity('u1'), abc.id, lookedUp('100000002'), t0)).rejects.toThrow(
      s.alreadyMember,
    );
    expect(await repo.get(testIdentity('u1'))).toMatchObject({
      status: 'approved',
      allianceId: elm.id,
      rank: 'R3',
    });
    expect((await repo.accounts(testIdentity('u1'))).map((a) => a.fid)).toEqual(['100000001']);
  });

  it('keeps a Player ID with its active owner and frees it when the owner left', async () => {
    const { repo, elm } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await expect(
      repo.submitRequest(testIdentity('u2'), elm.id, lookedUp('100000001'), t0),
    ).rejects.toMatchObject({
      message: s.fidTaken,
      detail: { key: 'register.fidTaken' },
    });
    expect(await repo.get(testIdentity('u2'))).toBeNull();
    expect(await repo.fidOwner('100000001')).toEqual({
      identityId: testIdentity('u1'),
      status: 'pending',
      kind: 'main',
    });
    await repo.markLeft([testIdentity('u1')]);
    await repo.submitRequest(testIdentity('u2'), elm.id, lookedUp('100000001'), t0);
    expect(await repo.fidOwner('100000001')).toEqual({
      identityId: testIdentity('u2'),
      status: 'pending',
      kind: 'main',
    });
    expect(await repo.accounts(testIdentity('u1'))).toEqual([]);
  });

  it('approves and rejects only pending requests', async () => {
    const { repo, elm } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    expect(await repo.approve(testIdentity('u1'), 'R2', testIdentity('staff'), t0)).toMatchObject({
      status: 'approved',
      rank: 'R2',
      approvedBy: testIdentity('staff'),
      approvedAt: t0,
    });
    expect(await repo.approve(testIdentity('u1'), 'R3', testIdentity('staff'), t0)).toBeNull();
    expect(await repo.reject(testIdentity('u1'), 'x', t0)).toBeNull();
    await repo.submitRequest(testIdentity('u2'), elm.id, lookedUp('100000002'), t0);
    expect(await repo.reject(testIdentity('u2'), 'Not in ELM', t0)).toMatchObject({
      status: 'rejected',
      rejectedReason: 'Not in ELM',
      rejectedAt: t0,
    });
    expect(await repo.accounts(testIdentity('u2'))).toEqual([]);
  });

  it('marks members as left and stops their gift codes', async () => {
    const { repo, elm, abc } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await repo.approve(testIdentity('u1'), 'R2', testIdentity('staff'), t0);
    await repo.submitRequest(testIdentity('u2'), abc.id, lookedUp('100000002'), t0);
    await repo.submitRequest(testIdentity('u3'), elm.id, lookedUp('100000003'), t0);
    await repo.reject(testIdentity('u3'), 'no', t0);
    expect(await repo.markLeft([testIdentity('u1'), testIdentity('u3'), testIdentity('ghost')])).toEqual([
      testIdentity('u1'),
    ]);
    expect((await repo.get(testIdentity('u1')))?.status).toBe('left');
    expect((await repo.accounts(testIdentity('u1'))).map((a) => a.giftcodesEnabled)).toEqual([false]);
    expect(await repo.markLeftInAlliances([abc.id])).toEqual([testIdentity('u2')]);
    expect(await repo.markLeft([])).toEqual([]);
    expect(await repo.markLeftInAlliances([])).toEqual([]);
  });

  it('adds farm accounts up to the limit and removes only farms', async () => {
    const { repo, elm } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await repo.approve(testIdentity('u1'), 'R2', testIdentity('staff'), t0);
    await repo.addFarm(testIdentity('u1'), lookedUp('200000001'), 2, t0);
    await repo.addFarm(testIdentity('u1'), lookedUp('200000002', { dataSource: 'manual' }), 2, t0);
    await expect(repo.addFarm(testIdentity('u1'), lookedUp('200000003'), 2, t0)).rejects.toThrow(
      s.tooManyFarms(2),
    );
    await repo.submitRequest(testIdentity('u2'), elm.id, lookedUp('100000002'), t0);
    await expect(repo.addFarm(testIdentity('u1'), lookedUp('100000002'), 5, t0)).rejects.toThrow(s.fidTaken);
    const accounts = await repo.accounts(testIdentity('u1'));
    expect(accounts.map((a) => [a.fid, a.kind])).toEqual([
      ['100000001', 'main'],
      ['200000001', 'farm'],
      ['200000002', 'farm'],
    ]);
    expect(accounts[2]?.lastSyncedAt).toBeNull();
    expect(await repo.removeFarm(testIdentity('u1'), '100000001')).toBe(false);
    expect(await repo.removeFarm(testIdentity('u1'), '200000001')).toBe(true);
    expect(await repo.removeFarm(testIdentity('u1'), '200000001')).toBe(false);
  });

  it('starts a new request with gift codes on, also for a member who left (leaving turned them off)', async () => {
    const { repo, elm } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await repo.approve(testIdentity('u1'), 'R2', testIdentity('staff'), t0);
    await repo.markLeft([testIdentity('u1')]);
    expect((await repo.accounts(testIdentity('u1'))).map((a) => a.giftcodesEnabled)).toEqual([false]);
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000002'), t0);
    expect((await repo.accounts(testIdentity('u1'))).map((a) => [a.fid, a.giftcodesEnabled])).toEqual([
      ['100000002', true],
    ]);
  });

  it("adds a farm with the gift code setting of the owner's main account", async () => {
    const { repo, elm } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await repo.approve(testIdentity('u1'), 'R2', testIdentity('staff'), t0);
    expect(await repo.addFarm(testIdentity('u1'), lookedUp('200000001'), 5, t0)).toBe(true);
    // The owner turned the main account off: a farm added later stays off.
    await repo.setGiftcodes(testIdentity('u1'), false, '100000001');
    expect(await repo.addFarm(testIdentity('u1'), lookedUp('200000002'), 5, t0)).toBe(false);
    expect((await repo.accounts(testIdentity('u1'))).map((a) => [a.fid, a.giftcodesEnabled])).toEqual([
      ['100000001', false],
      ['200000001', true],
      ['200000002', false],
    ]);
  });

  it('switches gift codes per account or for all', async () => {
    const { repo, elm } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await repo.approve(testIdentity('u1'), 'R2', testIdentity('staff'), t0);
    await repo.addFarm(testIdentity('u1'), lookedUp('200000001'), 5, t0);
    expect(await repo.setGiftcodes(testIdentity('u1'), false)).toBe(2);
    expect(await repo.setGiftcodes(testIdentity('u1'), true, '200000001')).toBe(1);
    expect((await repo.accounts(testIdentity('u1'))).map((a) => a.giftcodesEnabled)).toEqual([false, true]);
    expect(await repo.setGiftcodes(testIdentity('u1'), true, '999999999')).toBe(0);
  });

  it('turns gift codes on only for an approved member, checked in the same update, and off for anyone', async () => {
    const { repo, elm } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    expect(await repo.setGiftcodes(testIdentity('u1'), true)).toBe(0);
    expect(await repo.setGiftcodes(testIdentity('u1'), true, '100000001')).toBe(0);
    await repo.approve(testIdentity('u1'), 'R2', testIdentity('staff'), t0);
    expect(await repo.setGiftcodes(testIdentity('u1'), true)).toBe(1);
    // The member left: the update changes nothing, and turning off still works.
    await repo.markLeft([testIdentity('u1')]);
    expect(await repo.setGiftcodes(testIdentity('u1'), true)).toBe(0);
    expect((await repo.accounts(testIdentity('u1'))).map((a) => a.giftcodesEnabled)).toEqual([false]);
    expect(await repo.setGiftcodes(testIdentity('u1'), false)).toBe(1);
  });

  it('lists the accounts due for sync, never synced first', async () => {
    const { repo, elm } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await repo.approve(testIdentity('u1'), 'R2', testIdentity('staff'), t0);
    await repo.submitRequest(testIdentity('u2'), elm.id, lookedUp('100000002', { dataSource: 'manual' }), t0);
    await repo.approve(testIdentity('u2'), 'R2', testIdentity('staff'), t0);
    await repo.submitRequest(testIdentity('u3'), elm.id, lookedUp('100000003', { dataSource: 'manual' }), t0);
    await repo.addFarm(testIdentity('u1'), lookedUp('200000001', { dataSource: 'manual' }), 5, t0);
    const after = new Date(t0.getTime() + 1);
    const due = await repo.dueForSync('main', after, 10);
    expect(due.map((a) => a.fid)).toEqual(['100000002', '100000001']);
    expect(due[0]?.allianceId).toBe(elm.id);
    expect((await repo.dueForSync('main', t0, 10)).map((a) => a.fid)).toEqual(['100000002']);
    expect(await repo.dueForSync('main', after, 1)).toHaveLength(1);
    expect((await repo.dueForSync('farm', after, 10)).map((a) => a.fid)).toEqual(['200000001']);
  });

  it('gives the Discord id of the owner of an account due for sync, null for a person of the portal', async () => {
    const { repo, elm } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await repo.approve(testIdentity('u1'), 'R2', testIdentity('staff'), t0);
    const ana = await portalPerson(db, 'ana');
    await repo.submitRequest(ana.id, elm.id, lookedUp('100000004'), t0);
    await repo.approve(ana.id, 'R2', testIdentity('staff'), t0);
    const due = await repo.dueForSync('main', new Date(t0.getTime() + 1), 10);
    expect(Object.fromEntries(due.map((a) => [a.fid, a.discordUserId]))).toEqual({
      '100000001': 'u1',
      '100000004': null,
    });
  });

  it('saves synced data', async () => {
    const { repo, elm } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001', { dataSource: 'manual' }), t0);
    await repo.approve(testIdentity('u1'), 'R2', testIdentity('staff'), t0);
    await repo.addFarm(testIdentity('u1'), lookedUp('200000001'), 5, t0);
    const t1 = new Date(t0.getTime() + HOUR);
    await repo.updateMainSync(
      '100000001',
      { nickname: 'New', furnaceLevel: 85, kid: 99, ingameAllianceTag: 'XYZ', ingameRank: 'R2' },
      1,
      t1,
    );
    expect(await repo.mainAccount(testIdentity('u1'))).toMatchObject({
      nickname: 'New',
      furnaceLevel: 85,
      kid: 99,
      ingameAllianceTag: 'XYZ',
      ingameRank: 'R2',
      dataSource: 'whiteoutstats',
      allianceMismatchDays: 1,
      lastSyncedAt: t1,
    });
    await repo.updateFarmKid('200000001', 7, t1);
    const t2 = new Date(t1.getTime() + HOUR);
    await repo.touchSynced('100000001', t2);
    const [main, farm] = await repo.accounts(testIdentity('u1'));
    expect(farm).toMatchObject({ kid: 7, lastSyncedAt: t1, nickname: lookedUp('200000001').nickname });
    expect(main?.lastSyncedAt).toEqual(t2);
  });

  it('lists pending requests in order and deletes a member with all accounts', async () => {
    const { repo, elm } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await repo.submitRequest(
      testIdentity('u2'),
      elm.id,
      lookedUp('100000002'),
      new Date(t0.getTime() + 60_000),
    );
    expect((await repo.listPending(elm.id)).map((m) => m.identityId)).toEqual([
      testIdentity('u1'),
      testIdentity('u2'),
    ]);
    await repo.approve(testIdentity('u1'), 'R1', testIdentity('staff'), t0);
    expect((await repo.listPending(elm.id)).map((m) => m.identityId)).toEqual([testIdentity('u2')]);
    expect(await repo.deleteMember(testIdentity('u2'))).toBe(true);
    expect(await repo.accounts(testIdentity('u2'))).toEqual([]);
    expect(await repo.deleteMember(testIdentity('u2'))).toBe(false);
    expect((await repo.listAll()).map((m) => m.identityId)).toEqual([testIdentity('u1')]);
  });

  it('adds a member approved at once, with the main account and gift codes on', async () => {
    const { repo, elm } = await env();
    expect(
      await repo.addApproved(
        testIdentity('u1'),
        elm.id,
        lookedUp('100000001'),
        'R3',
        testIdentity('staff'),
        t0,
      ),
    ).toEqual({
      identityId: testIdentity('u1'),
      discordUserId: 'u1',
      allianceId: elm.id,
      rank: 'R3',
      status: 'approved',
      reviewMessageId: null,
      requestedAt: t0,
      approvedBy: testIdentity('staff'),
      approvedAt: t0,
      rejectedReason: null,
      rejectedAt: null,
      previouslyApproved: false,
    });
    expect(await repo.accounts(testIdentity('u1'))).toEqual([
      {
        ...lookedUp('100000001'),
        identityId: testIdentity('u1'),
        kind: 'main',
        allianceMismatchDays: 0,
        lastSyncedAt: t0,
        giftcodesEnabled: true,
      },
    ]);
  });

  it('adds over a rejection and a request without its card, never over an approved member or a card', async () => {
    const { repo, elm, abc } = await env();
    // Rejected an hour ago: the staff decides, there is no 24-hour wait.
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await repo.reject(testIdentity('u1'), 'no', t0);
    const later = new Date(t0.getTime() + HOUR);
    expect(
      await repo.addApproved(
        testIdentity('u1'),
        elm.id,
        lookedUp('100000001'),
        'R1',
        testIdentity('staff'),
        later,
      ),
    ).toMatchObject({
      status: 'approved',
      requestedAt: later,
      rejectedReason: null,
      rejectedAt: null,
    });
    // A request whose card was never posted.
    await repo.submitRequest(testIdentity('u2'), elm.id, lookedUp('100000002'), t0);
    expect(
      await repo.addApproved(
        testIdentity('u2'),
        abc.id,
        lookedUp('100000002'),
        'R2',
        testIdentity('staff'),
        t0,
      ),
    ).toMatchObject({
      status: 'approved',
      allianceId: abc.id,
    });
    // A request waiting with its card, and an approved member: nothing is written.
    await repo.submitRequest(testIdentity('u3'), elm.id, lookedUp('100000003'), t0);
    await repo.setReviewMessage(testIdentity('u3'), 'card-3');
    expect(
      await repo.addApproved(
        testIdentity('u3'),
        elm.id,
        lookedUp('200000003'),
        'R2',
        testIdentity('staff'),
        t0,
      ),
    ).toBeNull();
    expect(await repo.get(testIdentity('u3'))).toMatchObject({
      status: 'pending',
      rank: 'R1',
      reviewMessageId: 'card-3',
    });
    expect((await repo.accounts(testIdentity('u3'))).map((a) => a.fid)).toEqual(['100000003']);
    expect(
      await repo.addApproved(
        testIdentity('u1'),
        abc.id,
        lookedUp('200000001'),
        'R4',
        testIdentity('other'),
        t0,
      ),
    ).toBeNull();
    expect(await repo.get(testIdentity('u1'))).toMatchObject({
      allianceId: elm.id,
      rank: 'R1',
      approvedBy: testIdentity('staff'),
    });
    expect((await repo.accounts(testIdentity('u1'))).map((a) => a.fid)).toEqual(['100000001']);
  });

  it('brings back a member who left as previously approved, with the new main account', async () => {
    const { repo, elm } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await repo.approve(testIdentity('u1'), 'R3', testIdentity('staff'), t0);
    await repo.markLeft([testIdentity('u1')]);
    expect(
      await repo.addApproved(
        testIdentity('u1'),
        elm.id,
        lookedUp('100000002'),
        'R2',
        testIdentity('staff'),
        t0,
      ),
    ).toMatchObject({
      status: 'approved',
      rank: 'R2',
      previouslyApproved: true,
    });
    expect((await repo.accounts(testIdentity('u1'))).map((a) => [a.fid, a.kind, a.giftcodesEnabled])).toEqual(
      [['100000002', 'main', true]],
    );
  });

  it('takes the Player ID of a member who left, and refuses one of an active member without writing', async () => {
    const { repo, elm } = await env();
    await repo.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await repo.markLeft([testIdentity('u1')]);
    await repo.addApproved(
      testIdentity('u2'),
      elm.id,
      lookedUp('100000001'),
      'R1',
      testIdentity('staff'),
      t0,
    );
    expect(await repo.fidOwner('100000001')).toEqual({
      identityId: testIdentity('u2'),
      status: 'approved',
      kind: 'main',
    });
    expect(await repo.accounts(testIdentity('u1'))).toEqual([]);
    await expect(
      repo.addApproved(testIdentity('u3'), elm.id, lookedUp('100000001'), 'R1', testIdentity('staff'), t0),
    ).rejects.toThrow(s.addFidTaken('100000001'));
    expect(await repo.get(testIdentity('u3'))).toBeNull();
  });
});
