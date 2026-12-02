import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { AccountService } from '../../../src/modules/members/accountService.ts';
import { ManageService } from '../../../src/modules/members/manageService.ts';
import { ReconcileService } from '../../../src/modules/members/reconcileService.ts';
import {
  PENDING_REMINDER_JOB,
  RegistrationService,
} from '../../../src/modules/members/registrationService.ts';
import { ReviewService } from '../../../src/modules/members/reviewService.ts';
import { SyncService } from '../../../src/modules/members/syncService.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { membersEnv } from '../helpers/membersEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const t0 = new Date('2026-11-15T10:00:00Z');
const DAY = 24 * 3_600_000;

/** Every gateway call that reaches a person on Discord: a person without Discord must not trigger one. */
function watchPeopleCalls(gw: { getMember: unknown }) {
  const calls = ['getMember', 'addRoles', 'removeRoles', 'setNickname', 'sendDm'] as const;
  return calls.map((name) => vi.spyOn(gw as Record<(typeof calls)[number], never>, name));
}

/** A portal member, approved in the alliance with `fid` as main account. */
async function portalMember(
  e: Awaited<ReturnType<typeof membersEnv>>,
  name: string,
  fid: string,
  nickname = 'Ana',
) {
  const p = await portalPerson(db, name);
  await e.members.addApproved(
    p.id,
    e.elm.id,
    lookedUp(fid, { nickname }),
    'R2',
    testIdentity('r5'),
    new Date(),
  );
  return p;
}

describe('a member without Discord', () => {
  it('is approved with no roles, nickname or DM, and welcomed by nickname', async () => {
    const e = await membersEnv(db);
    const p = await portalPerson(db, 'ana');
    await e.members.submitRequest(p.id, e.elm.id, lookedUp('500000001', { nickname: 'Ana' }), t0);
    const before = new Map([...e.gw.members].map(([id, m]) => [id, [...m.roleIds].sort().join(',')]));
    const spies = watchPeopleCalls(e.gw);
    await new ReviewService(e.deps).approve(actorOf(5, e.elm.id, 'r5'), p.id, 'R1', t0);
    expect(await e.members.get(p.id)).toMatchObject({
      identityId: p.id,
      discordUserId: null,
      status: 'approved',
      approvedBy: testIdentity('r5'),
    });
    expect(e.gw.dms).toEqual([]);
    const after = new Map([...e.gw.members].map(([id, m]) => [id, [...m.roleIds].sort().join(',')]));
    expect(after).toEqual(before);
    const chat = await e.channel('chat', e.elm.id);
    expect(e.posts(chat).at(-1)?.payload.content).toBe('👋 Welcome Ana to **ELM**! (joined from the portal)');
    expect(e.posts(chat).at(-1)?.payload.allowedMentions).toEqual({ users: [] });
    // No getMember, roles, nickname or DM for them.
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('is never marked left by the reconciliation', async () => {
    const e = await membersEnv(db);
    const p = await portalPerson(db, 'ana');
    await e.members.addApproved(p.id, e.elm.id, lookedUp('500000002'), 'R1', testIdentity('r5'), t0);
    // The real list always has the bot in it: an empty one would skip the role check.
    e.gw.addMember('bot-1', { bot: true });
    await new ReconcileService(e.deps).reconcile();
    expect((await e.members.get(p.id))?.status).toBe('approved');
  });

  it('resolves a person stored before the migration (snowflake in a review button)', async () => {
    const e = await membersEnv(db);
    expect(await e.identities.resolveArg('u1')).toBe(testIdentity('u1'));
    expect(await e.identities.resolveArg(testIdentity('u1'))).toBe(testIdentity('u1'));
  });
});

describe('a member without Discord: what never reaches the gateway', () => {
  it('is rejected with no DM, and the card shows the nickname', async () => {
    const e = await membersEnv(db);
    const p = await portalPerson(db, 'ana');
    e.provider.add({ fid: '500000003', nickname: 'Ana' });
    await new RegistrationService(e.deps).confirm(p.id, e.elm.id, '500000003', t0);
    const staff = await e.channel('staff', e.elm.id);
    const card = e.posts(staff)[0]?.payload;
    expect(card?.content).toContain('Ana (portal)');
    expect(card?.content).not.toContain('<@u');
    const spies = watchPeopleCalls(e.gw);
    const { who } = await new ReviewService(e.deps).reject(
      actorOf(5, e.elm.id, 'r5'),
      p.id,
      'Not in ELM',
      t0,
    );
    expect((await e.members.get(p.id))?.status).toBe('rejected');
    // The rejection deletes the accounts: the edited card and the reply still name them by nickname.
    expect(who).toBe('Ana (portal)');
    const closed = e.gw.messages.get(e.posts(staff)[0]?.id ?? '')?.payload;
    expect(closed?.content).toBe(s.cardClosed('Ana (portal)'));
    expect(closed?.embeds?.[0]?.toJSON().fields?.[0]?.value).toBe('Ana (portal)');
    expect(e.posted.at(-1)).toContain('Ana (portal)');
    expect(e.gw.dms).toEqual([]);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'member.rejected'));
    expect(row?.target).toBe('Ana (portal)');
  });

  it('gets rank, transfer and removal without roles or nickname, and the notice names them', async () => {
    const e = await membersEnv(db);
    const p = await portalMember(e, 'ana', '500000004');
    const manage = new ManageService(e.deps);
    const admin = actorOf(0, null, 'admin', true);
    const spies = watchPeopleCalls(e.gw);
    await manage.changeRank(admin, p.id, 'R3');
    await manage.transfer(admin, p.id, 'ABC');
    expect(await e.members.get(p.id)).toMatchObject({ rank: 'R1', allianceId: e.abc.id, status: 'approved' });
    const notice = e.posts(await e.channel('staff', e.abc.id)).at(-1)?.payload.content ?? '';
    expect(notice).toContain('Ana (portal)');
    expect(notice).not.toContain('<@u');
    await manage.removeFromAlliance(admin, p.id);
    expect((await e.members.get(p.id))?.status).toBe('left');
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('is deleted by unregister with no roles or nickname to take back, and gets no Guest role', async () => {
    const e = await membersEnv(db);
    const p = await portalMember(e, 'ana', '500000005');
    const accounts = new AccountService(e.deps);
    const spies = watchPeopleCalls(e.gw);
    const visitor = await portalPerson(db, 'bob');
    await expect(accounts.becomeGuest(visitor.id)).rejects.toThrow(coreStrings.guildOnly);
    await accounts.unregister(p.id);
    expect(await e.members.get(p.id)).toBeNull();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'member.unregistered'));
    expect(row).toMatchObject({ actorId: p.id, target: 'Ana (portal)' });
    // #bot-log names them by nickname although the unregistration deleted the accounts.
    expect(e.posted.at(-1)).toContain('by Ana (portal) → Ana (portal)');
  });

  it('is synced without a nickname change, and the mismatch alert names them with no ping', async () => {
    const e = await membersEnv(db);
    const p = await portalMember(e, 'ana', '500000006');
    e.provider.add({ fid: '500000006', nickname: 'AnaNew', allianceTag: 'XYZ' });
    const sync = new SyncService(e.deps, { delayMs: 0, sleep: async () => {} });
    const spies = watchPeopleCalls(e.gw);
    await sync.syncMains(new Date(Date.now() + 2 * DAY));
    await sync.syncMains(new Date(Date.now() + 3 * DAY));
    expect((await e.members.mainAccount(p.id))?.nickname).toBe('AnaNew');
    const alert = e.posts(await e.channel('staff', e.elm.id)).at(-1)?.payload;
    expect(alert?.content).toBe(s.mismatchAlert('AnaNew (portal)', 'AnaNew', 'XYZ', 'ELM'));
    expect(alert?.allowedMentions).toEqual({ parse: [] });
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('is marked left with an archived alliance, and the report names them by nickname', async () => {
    const e = await membersEnv(db);
    const p = await portalMember(e, 'ana', '500000007');
    await e.members.transfer(p.id, e.abc.id);
    await e.repo.archive(e.abc.id);
    e.gw.addMember('bot-1', { bot: true });
    await new ReconcileService(e.deps).reconcile();
    expect((await e.members.get(p.id))?.status).toBe('left');
    expect(e.posted.at(-1)).toContain(s.reconcileLeft('Ana (portal)'));
  });
});

describe('a registration stored before the identities', () => {
  it('reminds the staff for an old { userId } payload exactly as for { identityId }', async () => {
    const e = await membersEnv(db);
    const service = new RegistrationService(e.deps);
    e.provider.add({ fid: '123456789' });
    await service.confirm(testIdentity('u1'), e.elm.id, '123456789', t0);
    const staff = await e.channel('staff', e.elm.id);
    const requestedAt = t0.toISOString();
    await service.handlePendingReminder({ identityId: testIdentity('u1'), requestedAt });
    await service.handlePendingReminder({ userId: 'u1', requestedAt });
    await service.handlePendingReminder({ userId: testIdentity('u1'), requestedAt });
    const [fresh, legacy, uuidInUserId] = e.posts(staff).slice(1);
    expect(fresh?.payload.content).toContain('<@u1>');
    expect(legacy?.payload).toEqual(fresh?.payload);
    expect(uuidInUserId?.payload).toEqual(fresh?.payload);
    // Somebody the bot never met: nothing to remind.
    await service.handlePendingReminder({ userId: '999999999999', requestedAt });
    expect(e.posts(staff)).toHaveLength(4);
    expect(PENDING_REMINDER_JOB).toBe('members.pending_reminder');
  });
});
