import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import { AccountService } from '../../../src/modules/members/accountService.ts';
import { unix } from '../../../src/modules/structure/duration.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { membersEnv } from '../helpers/membersEnv.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));
afterEach(() => vi.restoreAllMocks());

const t0 = new Date('2026-11-15T10:00:00Z');
const HOUR = 3_600_000;

async function env() {
  const e = await membersEnv(db);
  return { ...e, accounts: new AccountService(e.deps) };
}

describe('AccountService', () => {
  it('gives visitors the Guest role once, never to members', async () => {
    const { accounts, approved, gw, role, elm } = await env();
    gw.addMember('v1');
    const guest = await role('guest', null);
    expect(await accounts.becomeGuest(testIdentity('v1'))).toBe('added');
    expect(gw.members.get('v1')?.roleIds.has(guest)).toBe(true);
    expect(await accounts.becomeGuest(testIdentity('v1'))).toBe('already');
    await approved('u2', elm.id, 'R2', '100000002');
    await expect(accounts.becomeGuest(testIdentity('u2'))).rejects.toThrow(s.alreadyMember);
  });

  it('adds a looked-up farm account and enforces the limits', async () => {
    const { accounts, approved, provider, members, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    provider.add({ fid: '200000001', nickname: 'Farm1', kid: 5678 });
    expect(await accounts.addFarm(testIdentity('u1'), ' 200000001 ', t0)).toEqual({
      kind: 'added',
      nickname: 'Farm1',
      kid: 5678,
    });
    await expect(accounts.addFarm(testIdentity('u1'), '200000001', t0)).rejects.toThrow(s.fidAlreadyYours);
    await expect(accounts.addFarm(testIdentity('u1'), '100000001', t0)).rejects.toThrow(s.fidAlreadyYours);
    provider.add({ fid: '200000002' });
    await accounts.addFarm(testIdentity('u1'), '200000002', t0);
    await expect(accounts.addFarm(testIdentity('u1'), '200000003', t0)).rejects.toThrow(s.tooManyFarms(2));
    await approved('u3', elm.id, 'R1', '100000003');
    await expect(accounts.addFarm(testIdentity('u3'), '200000001', t0)).rejects.toThrow(s.fidTaken);
    await expect(accounts.addFarm(testIdentity('stranger'), '200000009', t0)).rejects.toThrow(s.onlyMembers);
    expect((await members.accounts(testIdentity('u1'))).map((a) => a.kind)).toEqual(['main', 'farm', 'farm']);
  });

  it('falls back to manual details for a farm Whiteout Stats does not know', async () => {
    const { accounts, approved, members, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    expect(await accounts.addFarm(testIdentity('u1'), '200000001', t0)).toEqual({
      kind: 'manual',
      fid: '200000001',
      reason: 'not_found',
    });
    expect(
      await accounts.addFarmManual(
        testIdentity('u1'),
        '200000001',
        { nickname: ' Farmy ', state: '5678' },
        t0,
      ),
    ).toEqual({
      nickname: 'Farmy',
      kid: 5678,
    });
    expect(await members.accounts(testIdentity('u1'))).toMatchObject([
      { kind: 'main' },
      { fid: '200000001', kind: 'farm', nickname: 'Farmy', kid: 5678, dataSource: 'manual' },
    ]);
    await expect(
      accounts.addFarmManual(testIdentity('u1'), '200000002', { nickname: 'X', state: 'abc' }, t0),
    ).rejects.toThrow(s.invalidState);
  });

  it('removes farm accounts but never the main one', async () => {
    const { accounts, approved, provider, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    provider.add({ fid: '200000001' });
    await accounts.addFarm(testIdentity('u1'), '200000001', t0);
    expect(await accounts.removeFarm(testIdentity('u1'), ' 200000001 ')).toBe('200000001');
    await expect(accounts.removeFarm(testIdentity('u1'), '100000001')).rejects.toThrow(s.cannotRemoveMain);
    await expect(accounts.removeFarm(testIdentity('u1'), '999999999')).rejects.toThrow(s.accountNotFound);
  });

  it('turns gift codes off and on', async () => {
    const { accounts, approved, provider, members, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    provider.add({ fid: '200000001' });
    await accounts.addFarm(testIdentity('u1'), '200000001', t0);
    expect(await accounts.setGiftcodes(testIdentity('u1'), false)).toBe(2);
    expect((await members.accounts(testIdentity('u1'))).map((a) => a.giftcodesEnabled)).toEqual([
      false,
      false,
    ]);
    expect(await accounts.setGiftcodes(testIdentity('u1'), true, ' 200000001 ')).toBe(1);
    await expect(accounts.setGiftcodes(testIdentity('u1'), true, '999999999')).rejects.toThrow(
      s.accountNotFound,
    );
    await expect(accounts.setGiftcodes(testIdentity('nobody'), true)).rejects.toThrow(s.notRegistered);
  });

  it('announces the accounts with gift codes on: a farm that takes them on, /account giftcodes on', async () => {
    const { accounts, approved, provider, members, accountEvents, elm } = await env();
    const announced: string[] = [];
    accountEvents.onGiftcodesOn('test', async (userId) => void announced.push(userId));
    await approved('u1', elm.id, 'R2', '100000001');
    provider.add({ fid: '200000001' });
    await accounts.addFarm(testIdentity('u1'), '200000001', t0);
    expect(announced).toEqual([testIdentity('u1')]);
    // Turned off: a farm added later is off too, and nothing is announced.
    expect(await accounts.setGiftcodes(testIdentity('u1'), false)).toBe(2);
    await accounts.addFarmManual(testIdentity('u1'), '200000002', { nickname: 'Farmy', state: '5678' }, t0);
    expect(announced).toEqual([testIdentity('u1')]);
    expect(await accounts.setGiftcodes(testIdentity('u1'), true, '200000002')).toBe(1);
    expect(announced).toEqual(Array(2).fill(testIdentity('u1')));
    await expect(accounts.setGiftcodes(testIdentity('u1'), true, '999999999')).rejects.toThrow(
      s.accountNotFound,
    );
    expect(announced).toEqual(Array(2).fill(testIdentity('u1')));
    // A listener that fails is logged and never fails the member's action.
    accountEvents.onGiftcodesOn('broken', async () => {
      throw new Error('db down');
    });
    expect(await accounts.setGiftcodes(testIdentity('u1'), true)).toBe(3);
    expect((await members.accounts(testIdentity('u1'))).map((a) => a.giftcodesEnabled)).toEqual([
      true,
      true,
      true,
    ]);
    expect(announced).toEqual(Array(3).fill(testIdentity('u1')));
  });

  it('turns gift codes on only for approved members, and off for anyone registered', async () => {
    const { accounts, approved, members, elm } = await env();
    await members.submitRequest(testIdentity('p1'), elm.id, lookedUp('100000002'), t0);
    await expect(accounts.setGiftcodes(testIdentity('p1'), true)).rejects.toThrow(s.onlyMembers);
    await approved('u1', elm.id, 'R2', '100000001');
    expect(await accounts.setGiftcodes(testIdentity('u1'), true)).toBe(1);
    // Removed by the staff (left) but still in the server: gift codes stop and stay off.
    await members.markLeft([testIdentity('u1')]);
    await expect(accounts.setGiftcodes(testIdentity('u1'), true)).rejects.toThrow(s.onlyMembers);
    expect(await accounts.setGiftcodes(testIdentity('u1'), false)).toBe(1);
    expect((await members.accounts(testIdentity('u1'))).map((a) => a.giftcodesEnabled)).toEqual([false]);
  });

  it('unregisters: data deleted, roles removed but Moderator, nickname reset, audit', async () => {
    const { accounts, approved, members, gw, posted, role, elm } = await env();
    await approved('u1', elm.id, 'R4', '100000001');
    const member = gw.members.get('u1');
    if (!member) throw new Error('missing member');
    member.nickname = '[ELM] Chief001';
    const moderator = await role('moderator', null);
    expect(moderator).toBeTruthy();
    member.roleIds.add(moderator);
    await accounts.unregister(testIdentity('u1'));
    expect(await members.get(testIdentity('u1'))).toBeNull();
    expect(await members.accounts(testIdentity('u1'))).toEqual([]);
    expect([...member.roleIds]).toEqual([moderator]);
    expect(member.nickname).toBeNull();
    expect(posted.at(-1)).toContain('member.unregistered');
    await expect(accounts.unregister(testIdentity('u1'))).rejects.toThrow(s.notRegistered);
  });

  it('writes the unregistration in the audit only once the registration is deleted and Discord is cleaned up', async () => {
    const { accounts, approved, members, gw, audit, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    const member = gw.members.get('u1');
    if (!member) throw new Error('missing member');
    member.nickname = '[ELM] Chief001';
    const roleIds = [...member.roleIds];
    expect(roleIds.length).toBeGreaterThan(0);
    const unregistered = () => db.select().from(auditLog).where(eq(auditLog.action, 'member.unregistered'));
    vi.spyOn(members, 'deleteMember').mockRejectedValueOnce(new Error('db down'));
    await expect(accounts.unregister(testIdentity('u1'))).rejects.toThrow('db down');
    // A failed deletion is not logged as an unregistration, and Discord is left as it was.
    expect(await unregistered()).toEqual([]);
    expect(await members.get(testIdentity('u1'))).not.toBeNull();
    expect([...member.roleIds]).toEqual(roleIds);
    expect(member.nickname).toBe('[ELM] Chief001');
    const record = audit.record.bind(audit);
    const seen: unknown[] = [];
    vi.spyOn(audit, 'record').mockImplementation(async (entry, options) => {
      seen.push({
        action: entry.action,
        registered: (await members.get(testIdentity('u1'))) !== null,
        roles: member.roleIds.size,
        nickname: member.nickname,
      });
      return record(entry, options);
    });
    await accounts.unregister(testIdentity('u1'));
    expect(seen).toEqual([{ action: 'member.unregistered', registered: false, roles: 0, nickname: null }]);
    expect(await unregistered()).toMatchObject([{ actorId: testIdentity('u1'), target: '<@u1>' }]);
  });

  it('has the other modules delete their data about the user', async () => {
    const { accounts, approved, userData, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    const erased: string[] = [];
    userData.onErase('suggestions', async (userId) => void erased.push(userId));
    await accounts.unregister(testIdentity('u1'));
    // Once before the registration is deleted, and once after it (a request on its way may have written in between).
    expect(erased).toEqual([testIdentity('u1'), testIdentity('u1')]);
  });

  it('keeps the registration when another module cannot delete its data, so the user can retry', async () => {
    const { accounts, approved, members, userData, posted, gw, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    const member = gw.members.get('u1');
    if (!member) throw new Error('missing member');
    member.nickname = '[ELM] Chief001';
    const roleIds = [...member.roleIds];
    let failing = true;
    userData.onErase('suggestions', async () => {
      if (failing) throw new Error('db down');
    });
    await expect(accounts.unregister(testIdentity('u1'))).rejects.toThrow(s.eraseFailed);
    expect(await members.get(testIdentity('u1'))).not.toBeNull();
    expect([...member.roleIds]).toEqual(roleIds);
    expect(member.nickname).toBe('[ELM] Chief001');
    expect(posted.at(-1)).toContain('member.erase_failed');
    expect(posted.at(-1)).toContain('suggestions');
    failing = false;
    await accounts.unregister(testIdentity('u1'));
    expect(await members.get(testIdentity('u1'))).toBeNull();
    expect(posted.at(-1)).toContain('member.unregistered');
  });

  it('keeps a recent rejection so the 24-hour block holds', async () => {
    const { accounts, members, elm } = await env();
    await members.submitRequest(testIdentity('u1'), elm.id, lookedUp('100000001'), t0);
    await members.reject(testIdentity('u1'), 'no', t0);
    await expect(accounts.unregister(testIdentity('u1'), new Date(t0.getTime() + 23 * HOUR))).rejects.toThrow(
      s.unregisterRejected(unix(new Date(t0.getTime() + 24 * HOUR))),
    );
    expect((await members.get(testIdentity('u1')))?.status).toBe('rejected');
    await accounts.unregister(testIdentity('u1'), new Date(t0.getTime() + 25 * HOUR));
    expect(await members.get(testIdentity('u1'))).toBeNull();
  });

  it('marks members who leave the server as left and stops their gift codes', async () => {
    const { accounts, approved, members, posted, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    await accounts.handleLeave(testIdentity('u1'));
    expect((await members.get(testIdentity('u1')))?.status).toBe('left');
    expect((await members.accounts(testIdentity('u1'))).map((a) => a.giftcodesEnabled)).toEqual([false]);
    expect(posted.at(-1)).toContain('member.left');
    const count = posted.length;
    await accounts.handleLeave(testIdentity('u1'));
    await accounts.handleLeave(testIdentity('stranger'));
    expect(posted).toHaveLength(count);
  });

  it('builds the profile of a registered user, with the sections of the other modules', async () => {
    const { accounts, approved, provider, profileSections, elm } = await env();
    profileSections.add('giftcodes', async (identityId) => ({
      name: 'Gift codes',
      value: `of ${identityId}`,
    }));
    await approved('u1', elm.id, 'R2', '100000001');
    provider.add({ fid: '200000001' });
    await accounts.addFarm(testIdentity('u1'), '200000001', t0);
    expect(await accounts.profile(testIdentity('u1'))).toMatchObject({
      identityId: testIdentity('u1'),
      allianceTag: 'ELM',
      member: { rank: 'R2', status: 'approved' },
      accounts: [
        { kind: 'main', fid: '100000001' },
        { kind: 'farm', fid: '200000001' },
      ],
      sections: [{ name: 'Gift codes', value: `of ${testIdentity('u1')}` }],
    });
    expect(await accounts.profile(testIdentity('nobody'))).toBeNull();
  });

  describe('applyDiscord', () => {
    /** A portal member approved as R3 who now has the Discord account `u1` (set straight in the database). */
    async function linked() {
      const e = await env();
      const p = await portalPerson(db, 'sasha');
      await e.members.submitRequest(p.id, e.elm.id, lookedUp('411111199', { nickname: 'Sasha' }), t0);
      await e.members.approve(p.id, 'R3', testIdentity('staff'), t0);
      await e.identities.linkDiscord(p.id, 'u1');
      return { ...e, id: p.id };
    }

    it('gives the roles of the rank and the nickname of a linked member', async () => {
      const { accounts, gw, id, role, elm } = await linked();
      gw.addMember('u1');
      expect(await accounts.applyDiscord(id)).toEqual([]);
      expect([...(gw.members.get('u1')?.roleIds ?? [])]).toEqual([await role('member', elm.id)]);
      expect(gw.members.get('u1')?.nickname).toBe('[ELM] Sasha');
    });

    it('turns a failed step into a note', async () => {
      const { accounts, gw, id } = await linked();
      const fake = gw.addMember('u1');
      fake.owner = true;
      gw.failOn = 'addRoles';
      expect(await accounts.applyDiscord(id)).toEqual([s.noteRolesFailed, s.noteNotRenamed]);
    });

    it('does nothing for a member outside the server, without Discord or not approved', async () => {
      const { accounts, gw, id, members, elm, identities } = await linked();
      expect(await accounts.applyDiscord(id)).toEqual([]);
      expect(gw.members.has('u1')).toBe(false);
      const noDiscord = await portalPerson(db, 'nodiscord');
      await members.submitRequest(noDiscord.id, elm.id, lookedUp('411111188'), t0);
      await members.approve(noDiscord.id, 'R1', testIdentity('staff'), t0);
      expect(await accounts.applyDiscord(noDiscord.id)).toEqual([]);
      const pending = await portalPerson(db, 'pending');
      await members.submitRequest(pending.id, elm.id, lookedUp('411111177'), t0);
      await identities.linkDiscord(pending.id, 'u2');
      gw.addMember('u2');
      expect(await accounts.applyDiscord(pending.id)).toEqual([]);
      expect(gw.members.get('u2')?.nickname).toBeNull();
    });
  });
});
