import type { AllianceRoleKey, AllianceRoleRef } from '../../core/actor.ts';
import type { Rank } from '../../core/permissions.ts';
import type { MemberStatus } from './types.ts';

export interface MemberState {
  allianceId: number;
  rank: Rank;
  status: MemberStatus;
}

export interface RoleChange {
  added: string[];
  removed: string[];
}

/** R1–R3 are not Discord roles: every member has {TAG}, R4 and R5 add their own role. */
export function keysForRank(rank: Rank): AllianceRoleKey[] {
  if (rank === 'R5') return ['member', 'r5'];
  if (rank === 'R4') return ['member', 'r4'];
  return ['member'];
}

export function expectedRoleIds(state: MemberState | null, refs: readonly AllianceRoleRef[]): Set<string> {
  if (!state || state.status !== 'approved') return new Set();
  const keys = keysForRank(state.rank);
  return new Set(
    refs.filter((r) => r.allianceId === state.allianceId && keys.includes(r.key)).map((r) => r.roleId),
  );
}

/** Only `managed` roles are ever removed: other roles (Guest, Diplomat, Admin, unmanaged) stay. */
export function diffRoles(
  held: readonly string[],
  expected: ReadonlySet<string>,
  managed: ReadonlySet<string>,
): RoleChange {
  const has = new Set(held);
  return {
    added: [...expected].filter((id) => !has.has(id)),
    removed: held.filter((id) => managed.has(id) && !expected.has(id)),
  };
}
