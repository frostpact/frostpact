import { describe, expect, it } from 'vitest';
import { RoleSync } from '../../../src/modules/members/roleSync.ts';
import { FakeGateway } from '../../fakes/fakeGateway.ts';
import { FakeManagedStore } from '../../fakes/fakeManagedStore.ts';

const ALLIANCE_ROLES = [
  [1, 'member', 'm1'],
  [1, 'r4', 'r41'],
  [1, 'r5', 'r51'],
  [2, 'member', 'm2'],
  [2, 'r4', 'r42'],
  [2, 'r5', 'r52'],
] as const;

async function setup() {
  const gw = new FakeGateway();
  const managed = new FakeManagedStore();
  for (const [allianceId, key, roleId] of ALLIANCE_ROLES) {
    await managed.upsert({ kind: 'role', key, allianceId, discordId: roleId, channelId: null });
    gw.roles.set(roleId, { id: roleId, name: roleId, position: 1, managed: false, permissions: 0n });
  }
  gw.roles.set('guest', { id: 'guest', name: 'Guest', position: 1, managed: false, permissions: 0n });
  return { gw, sync: new RoleSync({ managed, gateway: () => gw }) };
}

const rolesOf = (gw: FakeGateway, id: string) => [...(gw.members.get(id)?.roleIds ?? [])].sort();

describe('RoleSync', () => {
  it('gives an approved member the roles of their rank and alliance only', async () => {
    const { gw, sync } = await setup();
    gw.addMember('u1', { roleIds: ['m2', 'other'] });
    expect(await sync.apply('u1', { allianceId: 1, rank: 'R4', status: 'approved' })).toEqual({
      added: ['m1', 'r41'],
      removed: ['m2'],
    });
    expect(rolesOf(gw, 'u1')).toEqual(['m1', 'other', 'r41']);
  });

  it('drops extra roles only when the member holds them', async () => {
    const { gw, sync } = await setup();
    gw.addMember('u1', { roleIds: ['guest'] });
    gw.addMember('u2');
    const state = { allianceId: 1, rank: 'R2', status: 'approved' } as const;
    expect(await sync.apply('u1', state, ['guest'])).toEqual({ added: ['m1'], removed: ['guest'] });
    expect(await sync.apply('u2', state, ['guest'])).toEqual({ added: ['m1'], removed: [] });
    expect(rolesOf(gw, 'u1')).toEqual(['m1']);
  });

  it('removes every alliance role from non-members and skips users not in the server', async () => {
    const { gw, sync } = await setup();
    gw.addMember('u1', { roleIds: ['m1', 'r51', 'guest'] });
    expect(await sync.apply('u1', null)).toEqual({ added: [], removed: ['m1', 'r51'] });
    expect(rolesOf(gw, 'u1')).toEqual(['guest']);
    expect(await sync.apply('ghost', null)).toBeNull();
  });
});
