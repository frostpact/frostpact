import type { IdentityId } from './identity/types.ts';

export type Rank = 'R1' | 'R2' | 'R3' | 'R4' | 'R5';
export const RANKS: readonly Rank[] = ['R1', 'R2', 'R3', 'R4', 'R5'];

export type ActorLevel = 0 | 1 | 4 | 5;

export interface Actor {
  identityId: IdentityId;
  /** Null for a person without Discord: never sent to the gateway. */
  discordUserId: string | null;
  isAdmin: boolean;
  /** Holds the Moderator role of the template: moderation, none of the Admin functions. */
  isModerator: boolean;
  allianceId: number | null;
  level: ActorLevel;
}

export interface MemberTarget {
  identityId: IdentityId;
  allianceId: number;
  rank: Rank;
}

export function isRank(v: string): v is Rank {
  return (RANKS as readonly string[]).includes(v);
}

export function rankLevel(rank: Rank): number {
  return Number(rank.slice(1));
}

export function isStaffOf(actor: Actor, allianceId: number): boolean {
  return actor.isAdmin || (actor.allianceId === allianceId && actor.level >= 4);
}

export function canAssignRank(actor: Actor, allianceId: number, rank: Rank): boolean {
  if (actor.isAdmin) return true;
  return actor.allianceId === allianceId && actor.level >= 4 && actor.level > rankLevel(rank);
}

export function assignableRanks(actor: Actor, allianceId: number): Rank[] {
  return RANKS.filter((r) => canAssignRank(actor, allianceId, r));
}

export function canActOnMember(actor: Actor, target: MemberTarget): boolean {
  if (actor.isAdmin) return true;
  return (
    actor.identityId !== target.identityId &&
    actor.allianceId === target.allianceId &&
    actor.level >= 4 &&
    actor.level > rankLevel(target.rank)
  );
}

/** Silence a person of the portal without Discord: Admins, Moderators, and who can act on the member. */
export function canSilence(actor: Actor, target: MemberTarget): boolean {
  return actor.isAdmin || actor.isModerator || canActOnMember(actor, target);
}

export function canChangeRank(actor: Actor, target: MemberTarget, newRank: Rank): boolean {
  return canActOnMember(actor, target) && canAssignRank(actor, target.allianceId, newRank);
}

export function canAssignDiplomat(actor: Actor): boolean {
  return actor.isAdmin || actor.level === 5;
}

export function canManageCommonChannels(actor: Actor): boolean {
  return actor.isAdmin || actor.level === 5;
}

export function canCreateSharedTemp(actor: Actor): boolean {
  return actor.isAdmin || actor.level === 5;
}

/** Alliance events: the R4+ of that alliance. State events (allianceId null): Admins only. */
export function canManageEvents(actor: Actor, allianceId: number | null): boolean {
  return allianceId === null ? actor.isAdmin : isStaffOf(actor, allianceId);
}

/**
 * The status of a suggestion: Admins and Moderators on any suggestion, the R5 of the author's alliance on
 * the suggestions of that alliance.
 */
export function canChangeSuggestionStatus(actor: Actor, allianceId: number | null): boolean {
  if (actor.isAdmin || actor.isModerator) return true;
  return allianceId !== null && actor.allianceId === allianceId && actor.level === 5;
}

/** Who may use the staff panel: the Admins and every R4 and R5. */
export function canUsePanel(actor: Actor): boolean {
  return actor.isAdmin || actor.level >= 4;
}

/** Attendance lists: the staff of the alliance; for state events every R4+ and the Admins. */
export function canSeeAttendance(actor: Actor, allianceId: number | null): boolean {
  return allianceId === null ? canUsePanel(actor) : isStaffOf(actor, allianceId);
}
