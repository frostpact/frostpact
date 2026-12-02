import type { IdentityId } from '../../core/identity/types.ts';
import type { Actor } from '../../core/permissions.ts';
import { ApiError } from '../../core/web/errors.ts';
import type { MemberRepo } from '../members/memberRepo.ts';
import type { MemberRow } from '../members/types.ts';
import type { Alliance } from '../structure/allianceRepo.ts';
import { adminStrings as s } from './strings.ts';

/** The alliances a request reads: every one for an Admin, the own one for R4/R5. */
export interface ViewScope {
  /** An Admin looking at every alliance: rows without an alliance (state events, the log) are in too. */
  all: boolean;
  allianceIds: number[];
}

export function staffScope(actor: Actor, alliances: readonly Alliance[]): ViewScope {
  if (actor.isAdmin) return { all: true, allianceIds: alliances.map((a) => a.id) };
  return { all: false, allianceIds: actor.allianceId === null ? [] : [actor.allianceId] };
}

/** `?alliance=` of a list: unknown → 404, another alliance for R4/R5 → 403. */
export function viewScope(
  actor: Actor,
  alliances: readonly Alliance[],
  requested: number | undefined,
): ViewScope {
  const staff = staffScope(actor, alliances);
  if (requested === undefined) return staff;
  if (!alliances.some((a) => a.id === requested)) throw new ApiError(404, 'not_found', s.allianceNotFound);
  if (!staff.allianceIds.includes(requested)) throw new ApiError(403, 'forbidden', s.otherAlliance);
  return { all: false, allianceIds: [requested] };
}

export function inScope(scope: ViewScope, allianceId: number | null): boolean {
  return allianceId === null ? scope.all : scope.allianceIds.includes(allianceId);
}

/**
 * The member of a page or an action: unknown → 404 `Member not found.`, a member of another
 * alliance for R4/R5 → 403 `This belongs to another alliance.`. The rules of the action stay in the service.
 */
export async function memberInScope(
  repo: MemberRepo,
  actor: Actor,
  alliances: readonly Alliance[],
  identityId: IdentityId,
): Promise<MemberRow> {
  const member = await repo.get(identityId);
  if (!member) throw new ApiError(404, 'not_found', s.memberNotFound);
  if (!inScope(staffScope(actor, alliances), member.allianceId)) {
    throw new ApiError(403, 'forbidden', s.otherAlliance);
  }
  return member;
}

/**
 * The alliance of an event, a request reading it: a state event (null) is open to the
 * whole staff, as on Discord (canSeeAttendance); an alliance event of another alliance is 403 for R4/R5.
 */
export function checkEventScope(
  actor: Actor,
  alliances: readonly Alliance[],
  allianceId: number | null,
): void {
  if (allianceId !== null && !inScope(staffScope(actor, alliances), allianceId)) {
    throw new ApiError(403, 'forbidden', s.otherAlliance);
  }
}
