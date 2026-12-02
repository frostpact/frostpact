// The rules of attendance the events services and the panel share: what an answer means, who
// was a member when an occurrence started, when an occurrence is over. The panel reads them through
// src/modules/admin/attendance.ts.
import type { MemberStatus } from '../members/types.ts';
import type { EventRow, OccurrenceRow } from './types.ts';

const MINUTE_MS = 60_000;

/** What an answer means for attendance: going, maybe or not going. */
export type AnswerMeaning = 'going' | 'maybe' | 'notgoing';

/** "No" / "Not going" / "Unavailable" = not going, "Maybe" = maybe, anything else = going. */
export function optionState(option: string): AnswerMeaning {
  const o = option.toLowerCase();
  if (o.startsWith('no') || o.includes('not') || o.includes('unavailable')) return 'notgoing';
  if (o.includes('maybe')) return 'maybe';
  return 'going';
}

/** Approved before `at` (and approved or gone since): the occurrences from then on count for the member. */
export function wasMemberAt(m: { status: MemberStatus; approvedAt: Date | null }, at: Date): boolean {
  if (m.status !== 'approved' && m.status !== 'left') return false;
  return m.approvedAt !== null && m.approvedAt.getTime() <= at.getTime();
}

/** Closed by its job, or announced and past its end: the closing comes 30 minutes later, or late after an outage. */
export function occurrenceEnded(
  event: Pick<EventRow, 'durationMinutes'>,
  occurrence: Pick<OccurrenceRow, 'startsAt' | 'status'>,
  now: Date,
): boolean {
  if (occurrence.status === 'done') return true;
  const end = occurrence.startsAt.getTime() + event.durationMinutes * MINUTE_MS;
  return occurrence.status === 'posted' && end <= now.getTime();
}
