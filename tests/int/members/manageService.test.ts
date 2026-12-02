import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSessionStore } from '../../../src/core/web/sessions.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { ManageService } from '../../../src/modules/members/manageService.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import { structureStrings } from '../../../src/modules/structure/strings.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { membersEnv } from '../helpers/membersEnv.ts';
import { actorOf, moderatorOf } from '../helpers/structureEnv.ts';
import { testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const admin = actorOf(0, null, 'admin', true);
const sorted = (ids: Iterable<string> | undefined) => [...(ids ?? [])].sort();

async function env() {
  const e = await membersEnv(db);
  return {
    ...e,
    manage: new ManageService(e.deps),
    r4: actorOf(4, e.elm.id, 'r4'),
    r5: actorOf(5, e.elm.id, 'r5'),
  };
}

describe('ManageService', () => {
  it('lets an R4 change lower ranks, but not give R4 or touch another R4', async () => {
    const { manage, approved, members, elm, r4 } = await env();
    await approved('u2', elm.id, 'R2', '100000002');
    await approved('peer', elm.id, 'R4', '100000003');
    await manage.changeRank(r4, testIdentity('u2'), 'R3');
    expect((await members.get(testIdentity('u2')))?.rank).toBe('R3');
    await expect(manage.changeRank(r4, testIdentity('u2'), 'R4')).rejects.toThrow(coreStrings.noPermission);
    await expect(manage.changeRank(r4, testIdentity('peer'), 'R3')).rejects.toThrow(coreStrings.noPermission);
    await expect(manage.changeRank(moderatorOf(), testIdentity('u2'), 'R2')).rejects.toThrow(
      coreStrings.noPermission,
    );
    await expect(manage.changeRank(r4, testIdentity('u2'), 'R3')).rejects.toThrow(s.rankUnchanged('R3'));
    await expect(manage.changeRank(r4, testIdentity('p1'), 'R3')).rejects.toThrow(s.notAMember('<@p1>'));
  });

  it('audits a rank change even when Discord refuses the roles', async () => {
    const { manage, approved, members, gw, posted, elm, r5 } = await env();
    await approved('u2', elm.id, 'R2', '100000002');
    gw.failOn = 'addRoles';
    await expect(manage.changeRank(r5, testIdentity('u2'), 'R4')).rejects.toThrow(
      'simulated addRoles failure',
    );
    expect((await members.get(testIdentity('u2')))?.rank).toBe('R4');
    expect(posted.at(-1)).toContain('member.rank');
  });

  it('lets an R5 give R4 but not R5; only an Admin gives R5', async () => {
    const { manage, approved, gw, role, posted, elm, r5 } = await env();
    await approved('u2', elm.id, 'R3', '100000002');
    await manage.changeRank(r5, testIdentity('u2'), 'R4');
    expect(sorted(gw.members.get('u2')?.roleIds)).toEqual(
      sorted([await role('member', elm.id), await role('r4', elm.id)]),
    );
    await expect(manage.changeRank(r5, testIdentity('u2'), 'R5')).rejects.toThrow(coreStrings.noPermission);
    await manage.changeRank(admin, testIdentity('u2'), 'R5');
    expect(sorted(gw.members.get('u2')?.roleIds)).toEqual(
      sorted([await role('member', elm.id), await role('r5', elm.id)]),
    );
    expect(posted.at(-1)).toContain('member.rank');
  });

  it('moves a member to another alliance with rank R1, new roles, nickname and a notice', async () => {
    const { manage, approved, members, gw, role, channel, posted, elm, abc, r4 } = await env();
    await approved('u2', elm.id, 'R3', '100000002', 'Frosty');
    expect((await manage.transfer(r4, testIdentity('u2'), ' abc ')).tag).toBe('ABC');
    expect(await members.get(testIdentity('u2'))).toMatchObject({
      allianceId: abc.id,
      rank: 'R1',
      status: 'approved',
    });
    expect(sorted(gw.members.get('u2')?.roleIds)).toEqual([await role('member', abc.id)]);
    expect(gw.members.get('u2')?.nickname).toBe('[ABC] Frosty');
    const abcR4 = await role('r4', abc.id);
    expect(gw.messagesIn(await channel('staff', abc.id)).at(-1)).toEqual({
      content: s.transferNotice(abcR4, '<@u2>', 'ELM', 'ABC', '<@r4>'),
      allowedMentions: { roles: [abcR4] },
    });
    expect(posted.at(-1)).toContain('member.transferred');
  });

  it('refuses transfers from outside the alliance, to the same alliance or to unknown tags', async () => {
    const { manage, approved, elm, abc, r4 } = await env();
    await approved('u2', elm.id, 'R3', '100000002');
    await expect(manage.transfer(actorOf(5, abc.id, 'x'), testIdentity('u2'), 'ABC')).rejects.toThrow(
      coreStrings.noPermission,
    );
    await expect(manage.transfer(r4, testIdentity('u2'), 'ELM')).rejects.toThrow(s.sameAlliance);
    await expect(manage.transfer(r4, testIdentity('u2'), 'nope')).rejects.toThrow(
      structureStrings.allianceNotFound('NOPE'),
    );
    await expect(manage.transfer(r4, testIdentity('p1'), 'ABC')).rejects.toThrow(s.notAMember('<@p1>'));
  });

  it('removes a member from the alliance and manages the Diplomat role', async () => {
    const { manage, approved, members, gw, role, posted, elm, abc, r4 } = await env();
    await approved('u2', elm.id, 'R2', '100000002');
    const member = gw.members.get('u2');
    if (!member) throw new Error('missing member');
    member.nickname = '[ELM] Frosty';
    await manage.removeFromAlliance(r4, testIdentity('u2'));
    expect((await members.get(testIdentity('u2')))?.status).toBe('left');
    expect(sorted(member.roleIds)).toEqual([]);
    expect(member.nickname).toBeNull();
    expect(posted.at(-1)).toContain('member.removed');
    const diplomat = await role('diplomat', null);
    await expect(manage.setDiplomat(r4, 'u2', true)).rejects.toThrow(coreStrings.noPermission);
    await expect(manage.setDiplomat(moderatorOf(), 'u2', true)).rejects.toThrow(coreStrings.noPermission);
    await manage.setDiplomat(actorOf(5, abc.id, 'r5abc'), 'u2', true);
    expect(member.roleIds.has(diplomat)).toBe(true);
    await manage.setDiplomat(admin, 'u2', false);
    expect(member.roleIds.has(diplomat)).toBe(false);
    await expect(manage.setDiplomat(admin, 'ghost', true)).rejects.toThrow(s.userNotInServer);
  });

  it('removing a member from the alliance ends their portal sessions and the panel ones opened from the portal', async () => {
    const { manage, approved, elm, r4, deps } = await env();
    const row = await approved('u2', elm.id, 'R2', '100000002');
    const store = new WebSessionStore(db);
    const subject = { kind: 'portal_member', id: row.identityId } as const;
    await store.create('portal', subject, new Date());
    await store.create('portal', subject, new Date());
    const panel = await store.create('admin', subject, new Date());
    await manage.removeFromAlliance(r4, row.identityId);
    expect(await store.listSubject('portal', 'portal_member', row.identityId)).toEqual([]);
    expect(await store.resolve('admin', panel, new Date())).toBeNull();
    // A failing store only goes to the log: the removal is done and the answer is the same.
    const other = await approved('u3', elm.id, 'R2', '100000003');
    deps.portalSessions = {
      revokeIdentity: async () => {
        throw new Error('boom');
      },
    };
    await manage.removeFromAlliance(r4, other.identityId);
    expect((await deps.repo.get(other.identityId))?.status).toBe('left');
  });
});
