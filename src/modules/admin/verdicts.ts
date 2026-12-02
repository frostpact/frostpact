import {
  canActOnMember,
  canAssignDiplomat,
  canChangeRank,
  canManageEvents,
  isStaffOf,
  RANKS,
  type Actor,
  type Rank,
} from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import type { Verdict } from '../../core/web/apiTypes.ts';
import { occurrenceEnded } from '../events/attendanceRules.ts';
import { eventsStrings } from '../events/strings.ts';
import type { EventRow, OccurrenceRow } from '../events/types.ts';
import { membersStrings } from '../members/strings.ts';
import type { MemberRow as BotMember } from '../members/types.ts';
import type { MemberActions } from './api/types.ts';
import { adminStrings as s } from './strings.ts';

// The verdicts of each row: the rules of core/permissions.ts and the states the services
// refuse, with the reason in English. The web shows them, disabled with the reason; it never computes a rule.

export const OK: Verdict = { ok: true };
export const no = (reason: string): Verdict => ({ ok: false, reason });
/** The first refusal, or OK. */
export const firstNo = (...verdicts: Verdict[]): Verdict => verdicts.find((v) => !v.ok) ?? OK;

/** canActOnMember, with the reason of the rule that fails (`src/core/permissions.ts`). */
export function actOnMember(actor: Actor, member: BotMember): Verdict {
  if (canActOnMember(actor, member)) return OK;
  if (actor.identityId === member.identityId) return no(s.ownMembership);
  if (actor.allianceId !== member.allianceId) return no(s.memberOtherAlliance);
  return no(s.staffAbove(member.rank));
}

export interface ActionContext {
  /** The name of the row, for "{nickname} is not an approved member.". */
  nickname: string;
  /** The user is in the server: the Diplomat role is a Discord role. */
  inServer: boolean;
  /** The active alliances: the destinations of Move. */
  activeAllianceIds: readonly number[];
}

/**
 * What the actor may do to a member from the panel, as ManageService decides it: rank, move and remove only for an
 * approved member the actor can act on (canActOnMember), the Diplomat role for R5 and Admins on a member in the
 * server. `rankOptions` are the ranks canChangeRank allows, without the current one.
 */
export function memberActions(actor: Actor, member: BotMember, ctx: ActionContext): MemberActions {
  const approved = member.status === 'approved' ? OK : no(s.notApproved(ctx.nickname));
  const act = firstNo(approved, actOnMember(actor, member));
  const rankOptions = act.ok ? RANKS.filter((r) => r !== member.rank && canChangeRank(actor, member, r)) : [];
  const transferTo = act.ok
    ? ctx.activeAllianceIds.filter((id) => id !== member.allianceId).map((id) => String(id))
    : [];
  return {
    rank: firstNo(act, rankOptions.length > 0 ? OK : no(s.ranksBelowOwn)),
    rankOptions,
    transfer: firstNo(act, transferTo.length > 0 ? OK : no(s.noOtherAlliance)),
    transferTo,
    remove: act,
    diplomat: firstNo(
      approved,
      canAssignDiplomat(actor) ? OK : no(s.diplomatR5),
      // The Diplomat role is a Discord role: a member without Discord (a portal member) cannot hold it.
      member.discordUserId === null ? no(s.noDiscord) : OK,
      ctx.inServer ? OK : no(membersStrings.userNotInServer),
    ),
  };
}

/** Approve and Reject of a request (ReviewService.checkCanReview), with the ranks the actor may give. */
export function reviewVerdict(actor: Actor, member: BotMember, ranks: readonly Rank[]): Verdict {
  if (!isStaffOf(actor, member.allianceId)) return no(s.requestOtherAlliance);
  if (!actor.isAdmin && actor.identityId === member.identityId) return no(s.ownRequest);
  return ranks.length > 0 ? OK : no(coreStrings.noPermission);
}

/** canManageEvents with the reason: state events are the Admins'. */
export function manageEvents(actor: Actor, allianceId: number | null): Verdict {
  if (canManageEvents(actor, allianceId)) return OK;
  return no(allianceId === null ? s.stateEventsAdmin : s.eventOtherAlliance);
}

/** Marking an occurrence, as AttendanceService.mark decides it: managers, ended, not cancelled. */
export function markVerdict(
  actor: Actor,
  event: EventRow,
  occurrence: Pick<OccurrenceRow, 'startsAt' | 'status'> | null,
  now: Date,
): Verdict {
  const manage = manageEvents(actor, event.allianceId);
  if (!manage.ok) return manage;
  if (occurrence?.status === 'skipped') return no(eventsStrings.markCancelled);
  if (occurrence === null || !occurrenceEnded(event, occurrence, now)) return no(eventsStrings.markNotEnded);
  return OK;
}
