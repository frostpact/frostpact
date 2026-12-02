import { describe, expect, it } from 'vitest';
import {
  ActorService,
  allianceRolesOf,
  resolveActor,
  type AllianceRoleRef,
} from '../../../src/core/actor.ts';
import type { IdentityRepo } from '../../../src/core/identity/identityRepo.ts';
import { FakeManagedStore } from '../../fakes/fakeManagedStore.ts';
import { testIdentity } from '../../helpers/people.ts';

/** The identities of the unit tests need no database: the id of a name is deterministic. */
const identities = { forDiscord: async (id: string) => testIdentity(id) } as unknown as IdentityRepo;

const roles: AllianceRoleRef[] = [
  { allianceId: 1, key: 'member', roleId: 'elm' },
  { allianceId: 1, key: 'r4', roleId: 'elm-r4' },
  { allianceId: 1, key: 'r5', roleId: 'elm-r5' },
  { allianceId: 2, key: 'member', roleId: 'abc' },
];

describe('resolveActor', () => {
  it('recognises admins by role or by permission', () => {
    expect(
      resolveActor(
        { identityId: testIdentity('u'), userId: 'u', roleIds: ['admin'], hasAdministrator: false },
        'admin',
        roles,
      ).isAdmin,
    ).toBe(true);
    expect(
      resolveActor(
        { identityId: testIdentity('u'), userId: 'u', roleIds: [], hasAdministrator: true },
        'admin',
        roles,
      ).isAdmin,
    ).toBe(true);
  });
  it('takes the highest alliance role', () => {
    expect(
      resolveActor(
        { identityId: testIdentity('u'), userId: 'u', roleIds: ['elm', 'elm-r4'], hasAdministrator: false },
        'admin',
        roles,
      ),
    ).toEqual({
      identityId: testIdentity('u'),
      discordUserId: 'u',
      isAdmin: false,
      isModerator: false,
      allianceId: 1,
      level: 4,
    });
    expect(
      resolveActor(
        { identityId: testIdentity('u'), userId: 'u', roleIds: ['elm-r5', 'elm'], hasAdministrator: false },
        'admin',
        roles,
      ).level,
    ).toBe(5);
    expect(
      resolveActor(
        { identityId: testIdentity('u'), userId: 'u', roleIds: ['abc'], hasAdministrator: false },
        'admin',
        roles,
      ),
    ).toMatchObject({
      allianceId: 2,
      level: 1,
    });
  });
  it('recognises Moderators by the role of the template, apart from Admins', () => {
    const src = (roleIds: string[], hasAdministrator = false) => ({
      identityId: testIdentity('u'),
      userId: 'u',
      roleIds,
      hasAdministrator,
    });
    expect(resolveActor(src(['mod', 'elm']), 'admin', roles, 'mod')).toEqual({
      identityId: testIdentity('u'),
      discordUserId: 'u',
      isAdmin: false,
      isModerator: true,
      allianceId: 1,
      level: 1,
    });
    expect(resolveActor(src(['admin']), 'admin', roles, 'mod')).toMatchObject({
      isAdmin: true,
      isModerator: false,
    });
    expect(resolveActor(src([], true), 'admin', roles, 'mod').isModerator).toBe(false);
    // Before /setup apply the role does not exist yet.
    expect(resolveActor(src(['mod']), 'admin', roles).isModerator).toBe(false);
  });
  it('returns level 0 without alliance roles', () => {
    expect(
      resolveActor(
        { identityId: testIdentity('u'), userId: 'u', roleIds: ['x'], hasAdministrator: false },
        'admin',
        roles,
      ),
    ).toMatchObject({
      allianceId: null,
      level: 0,
    });
  });
});

describe('allianceRolesOf', () => {
  it('keeps only alliance member/R4/R5 roles', () => {
    expect(
      allianceRolesOf([
        { kind: 'role', key: 'member', allianceId: 1, discordId: 'a', channelId: null },
        { kind: 'role', key: 'guest', allianceId: null, discordId: 'g', channelId: null },
        { kind: 'channel', key: 'chat', allianceId: 1, discordId: 'c', channelId: null },
      ]),
    ).toEqual([{ allianceId: 1, key: 'member', roleId: 'a' }]);
  });
});

describe('ActorService', () => {
  it('finds the Moderator role among the managed objects', async () => {
    const managed = new FakeManagedStore();
    await managed.upsert({
      kind: 'role',
      key: 'moderator',
      allianceId: null,
      discordId: 'mod',
      channelId: null,
    });
    const service = new ActorService(managed, 'admin', async () => new Set(), identities);
    const actor = await service.resolve({ userId: 'u', roleIds: ['mod'], hasAdministrator: false });
    expect(actor).toMatchObject({ isAdmin: false, isModerator: true, allianceId: null, level: 0 });
    expect((await service.resolve({ userId: 'u', roleIds: [], hasAdministrator: true })).isModerator).toBe(
      false,
    );
  });
  it('builds the actor of a server member like the one of an interaction', async () => {
    const managed = new FakeManagedStore();
    await managed.upsert({ kind: 'role', key: 'r4', allianceId: 1, discordId: 'elm-r4', channelId: null });
    const service = new ActorService(managed, 'admin', async () => new Set([1]), identities);
    const info = {
      id: 'u',
      roleIds: ['elm-r4'],
      bot: false,
      displayName: 'Dax',
      username: 'dax',
      timeoutUntil: null,
    };
    expect(await service.fromMember({ ...info, administrator: false })).toEqual({
      identityId: testIdentity('u'),
      discordUserId: 'u',
      isAdmin: false,
      isModerator: false,
      allianceId: 1,
      level: 4,
    });
    expect((await service.fromMember({ ...info, roleIds: [], administrator: true })).isAdmin).toBe(true);
  });
  it('ignores roles of archived alliances', async () => {
    const managed = new FakeManagedStore();
    await managed.upsert({ kind: 'role', key: 'member', allianceId: 1, discordId: 'm1', channelId: null });
    await managed.upsert({ kind: 'role', key: 'r5', allianceId: 2, discordId: 'r5-2', channelId: null });
    const service = new ActorService(managed, 'admin', async () => new Set([1]), identities);
    const actor = await service.resolve({ userId: 'u', roleIds: ['m1', 'r5-2'], hasAdministrator: false });
    expect(actor).toMatchObject({ allianceId: 1, level: 1 });
  });
  it('builds the Actor of a person without Discord from the roles the sync would give', async () => {
    const managed = new FakeManagedStore();
    await managed.upsert({ kind: 'role', key: 'member', allianceId: 1, discordId: 'm1', channelId: null });
    await managed.upsert({ kind: 'role', key: 'r4', allianceId: 1, discordId: 'r4-1', channelId: null });
    await managed.upsert({ kind: 'role', key: 'r5', allianceId: 2, discordId: 'r5-2', channelId: null });
    await managed.upsert({
      kind: 'role',
      key: 'moderator',
      allianceId: null,
      discordId: 'mod',
      channelId: null,
    });
    const service = new ActorService(managed, 'admin', async () => new Set([1]), identities);
    const id = testIdentity('portal:ana');
    expect(await service.fromRoles(id, ['m1', 'r4-1'])).toEqual({
      identityId: id,
      discordUserId: null,
      isAdmin: false,
      isModerator: false,
      allianceId: 1,
      level: 4,
    });
    expect((await service.fromRoles(id, ['r5-2'])).level).toBe(0);
    expect((await service.fromRoles(id, [])).level).toBe(0);
    expect(await service.fromRoles(id, ['admin', 'mod'])).toMatchObject({
      isAdmin: false,
      isModerator: false,
    });
  });
});
