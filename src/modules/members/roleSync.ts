import { allianceRolesOf, type AllianceRoleRef } from '../../core/actor.ts';
import type { GuildGateway, MemberInfo } from '../../core/gateway/types.ts';
import type { ManagedStore } from '../../core/managed.ts';
import { diffRoles, expectedRoleIds, type MemberState, type RoleChange } from './roles.ts';

export interface RoleSyncDeps {
  managed: ManagedStore;
  gateway: () => GuildGateway;
}

/** Keeps a member's alliance roles ({TAG}, {TAG} R4, {TAG} R5 of every alliance) in line with the database. */
export class RoleSync {
  private readonly deps: RoleSyncDeps;

  constructor(deps: RoleSyncDeps) {
    this.deps = deps;
  }

  async refs(): Promise<AllianceRoleRef[]> {
    return allianceRolesOf(await this.deps.managed.list());
  }

  /** `extraRemove`: other roles to drop when held (e.g. Guest on approval). */
  async applyTo(
    member: MemberInfo,
    state: MemberState | null,
    refs: readonly AllianceRoleRef[],
    extraRemove: readonly string[] = [],
  ): Promise<RoleChange> {
    const managed = new Set(refs.map((r) => r.roleId));
    const change = diffRoles(member.roleIds, expectedRoleIds(state, refs), managed);
    const removed = [
      ...change.removed,
      ...extraRemove.filter((id) => member.roleIds.includes(id) && !change.removed.includes(id)),
    ];
    const gw = this.deps.gateway();
    if (change.added.length > 0) await gw.addRoles(member.id, change.added);
    if (removed.length > 0) await gw.removeRoles(member.id, removed);
    return { added: change.added, removed };
  }

  /** Null when the user is not in the server. */
  async apply(
    discordUserId: string,
    state: MemberState | null,
    extraRemove: readonly string[] = [],
  ): Promise<RoleChange | null> {
    const member = await this.deps.gateway().getMember(discordUserId);
    return member ? this.applyTo(member, state, await this.refs(), extraRemove) : null;
  }
}
