import { asc } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import { SessionStore } from '../../../src/core/sessions.ts';
import { AccountService } from '../../../src/modules/members/accountService.ts';
import { MemberAddService } from '../../../src/modules/members/addService.ts';
import { ManageService } from '../../../src/modules/members/manageService.ts';
import { RegistrationService } from '../../../src/modules/members/registrationService.ts';
import { ReviewService } from '../../../src/modules/members/reviewService.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { membersEnv } from '../helpers/membersEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { personOf, testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const t0 = new Date('2026-11-15T10:00:00Z');
const admin = actorOf(0, null, 'admin', true);

/** The action and the alliance of every row of the log, oldest first. */
const rows = async () =>
  (await db.select().from(auditLog).orderBy(asc(auditLog.id))).map((r) => [r.action, r.allianceId]);

/** The alliance of every row the members services write. */
describe('the alliance of the log rows of the members module', () => {
  it('gives a change to a member the alliance the member is in before it', async () => {
    const e = await membersEnv(db);
    const manage = new ManageService(e.deps);
    await e.approved('u1', e.elm.id, 'R2', '111111111');
    await e.approved('u2', e.elm.id, 'R2', '111111112');
    await manage.changeRank(admin, testIdentity('u1'), 'R3');
    // Moved from ELM: the row is ELM's; ABC sees it through details.to.
    await manage.transfer(admin, testIdentity('u1'), 'ABC');
    await manage.removeFromAlliance(admin, testIdentity('u2'));
    expect(await rows()).toEqual([
      ['member.rank', e.elm.id],
      ['member.transferred', e.elm.id],
      ['member.removed', e.elm.id],
    ]);
  });

  it('gives the Diplomat role the alliance of an approved member, none for any other user', async () => {
    const e = await membersEnv(db);
    const manage = new ManageService(e.deps);
    await e.approved('u1', e.abc.id, 'R2', '111111111');
    e.gw.addMember('guest-1');
    await manage.setDiplomat(admin, 'u1', true);
    await manage.setDiplomat(admin, 'guest-1', true);
    await manage.setDiplomat(admin, 'guest-1', false);
    expect(await rows()).toEqual([
      ['member.diplomat_added', e.abc.id],
      ['member.diplomat_added', null],
      ['member.diplomat_removed', null],
    ]);
  });

  it('gives an approval, a rejection and an add the alliance of the request', async () => {
    const e = await membersEnv(db);
    const registration = new RegistrationService(e.deps);
    const review = new ReviewService(e.deps);
    for (const [userId, fid] of [
      ['u1', '123456781'],
      ['u2', '123456782'],
    ] as const) {
      e.provider.add({ fid });
      e.gw.addMember(userId, { roleIds: [await e.role('guest', null)] });
      await registration.confirm(personOf(userId).id, e.abc.id, fid, t0);
    }
    await review.approve(admin, testIdentity('u1'), 'R2', t0);
    await review.reject(admin, testIdentity('u2'), 'Not in the alliance', t0);
    e.provider.add({ fid: '123456783', nickname: 'Added' });
    e.gw.addMember('u3', { roleIds: [await e.role('guest', null)] });
    const add = new MemberAddService(e.deps, new SessionStore(db));
    const preview = await add.start(
      admin,
      { userId: 'u3', fid: '123456783', rank: 'R1', allianceTag: 'ABC' },
      t0,
    );
    await add.confirm(preview.sessionId, admin, t0);
    expect(await rows()).toEqual([
      ['member.approved', e.abc.id],
      ['member.rejected', e.abc.id],
      ['member.added', e.abc.id],
    ]);
  });

  it('gives a member who leaves or unregisters the alliance of the row read before', async () => {
    const e = await membersEnv(db);
    const accounts = new AccountService(e.deps);
    await e.approved('u1', e.abc.id, 'R2', '111111111');
    await e.approved('u2', e.elm.id, 'R2', '111111112');
    await e.approved('u3', e.elm.id, 'R2', '111111113');
    await accounts.handleLeave(testIdentity('u1'));
    await accounts.unregister(testIdentity('u2'));
    e.userData.onErase('suggestions', async () => {
      throw new Error('down');
    });
    await expect(accounts.unregister(testIdentity('u3'))).rejects.toThrow();
    expect(await rows()).toEqual([
      ['member.left', e.abc.id],
      ['member.unregistered', e.elm.id],
      ['member.erase_failed', e.elm.id],
    ]);
  });
});
