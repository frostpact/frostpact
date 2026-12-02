// The attendance rules, ported as they are: the overview, the members
// list and the matrix all read them from here. What an answer means and who was a member
// when an occurrence started are the events module's, shared with AttendanceService.
import type { IdentityId } from '../../core/identity/types.ts';
import { optionState, wasMemberAt } from '../events/attendanceRules.ts';
import type { MemberStatus } from '../members/types.ts';
import type { AttendanceState } from './api/types.ts';

export { optionState, wasMemberAt };

export interface AttMember {
  id: IdentityId;
  allianceId: number;
  status: MemberStatus;
  approvedAt: Date | null;
}

export interface AttOccurrence {
  id: number;
  eventId: number;
  /** The alliance of the event; null for a state event. */
  allianceId: number | null;
  startsAt: Date;
  status: 'scheduled' | 'posted' | 'done' | 'skipped';
}

export interface AttendanceIndex {
  /** occurrence|identity → the option answered. */
  rsvp: Map<string, string>;
  /** occurrence|identity → the staff's mark. */
  mark: Map<string, boolean>;
}

/** The key of an answer or a mark in an AttendanceIndex. */
export const attendanceKey = (occurrenceId: number, memberId: IdentityId) => `${occurrenceId}|${memberId}`;
const key = attendanceKey;

export function indexAttendance(
  rsvps: readonly { occurrenceId: number; identityId: IdentityId; option: string }[],
  marks: readonly { occurrenceId: number; identityId: IdentityId; present: boolean }[] = [],
): AttendanceIndex {
  return {
    rsvp: new Map(rsvps.map((r) => [key(r.occurrenceId, r.identityId), r.option])),
    mark: new Map(marks.map((m) => [key(m.occurrenceId, m.identityId), m.present])),
  };
}

export function cellState(m: AttMember, occ: AttOccurrence, idx: AttendanceIndex): AttendanceState {
  if (!wasMemberAt(m, occ.startsAt)) return 'notmember';
  if (occ.status === 'done') {
    const mark = idx.mark.get(key(occ.id, m.id));
    if (mark !== undefined) return mark ? 'present' : 'absent';
  }
  const option = idx.rsvp.get(key(occ.id, m.id));
  return option === undefined ? 'noanswer' : optionState(option);
}

/** The occurrences that concern a member: their alliance's events and the state events, not skipped, by start. */
export function occurrencesFor(m: AttMember, occurrences: readonly AttOccurrence[]): AttOccurrence[] {
  return occurrences
    .filter((o) => (o.allianceId === m.allianceId || o.allianceId === null) && o.status !== 'skipped')
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

/** The last n ended occurrences of a member, oldest first (the dots read left to right). */
export function lastStates(
  m: AttMember,
  occurrences: readonly AttOccurrence[],
  idx: AttendanceIndex,
  n = 8,
): { occurrence: AttOccurrence; state: AttendanceState }[] {
  const ended = occurrencesFor(m, occurrences).filter((o) => o.status === 'done');
  return ended.slice(-n).map((o) => ({ occurrence: o, state: cellState(m, o, idx) }));
}

/** The ended occurrences a member could attend since `since` and the share attended (0–100); null when none. */
export function attendanceRate(
  m: AttMember,
  occurrences: readonly AttOccurrence[],
  idx: AttendanceIndex,
  since?: Date,
): { rate: number; eligible: number } | null {
  const ended = occurrencesFor(m, occurrences).filter(
    (o) => o.status === 'done' && (since === undefined || o.startsAt.getTime() >= since.getTime()),
  );
  const states = ended.map((o) => cellState(m, o, idx)).filter((s) => s !== 'notmember');
  if (states.length === 0) return null;
  const attended = states.filter((s) => s === 'present' || s === 'going').length;
  return { rate: (attended / states.length) * 100, eligible: states.length };
}
