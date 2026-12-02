import { desc, inArray } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { giftCodeRedemptions } from '../../../core/db/schema.ts';
import type { MemberRow as BotMember } from '../../members/types.ts';
import type { AttendanceDot, MemberDetail } from '../api/types.ts';
import {
  attendanceRate,
  cellState,
  indexAttendance,
  occurrencesFor,
  type AttMember,
  type AttendanceIndex,
} from '../attendance.ts';
import { endedOccurrences, marksOf, rsvpsOf, type EndedOccurrence } from './attendanceData.ts';

const DAY_MS = 86_400_000;
/** The newest rows on a member's page: the gift code results, and the Activity of the member too (members.ts). */
export const DETAIL_ROWS = 50;

/** What the attendance rules need to know about a member. */
export function attMember(m: BotMember): AttMember {
  return { id: m.identityId, allianceId: m.allianceId, status: m.status, approvedAt: m.approvedAt };
}

export function dotOf(o: EndedOccurrence, state: AttendanceDot['state']): AttendanceDot {
  return {
    occurrenceId: String(o.id),
    eventId: String(o.eventId),
    eventName: o.name,
    startsAt: o.startsAt.toISOString(),
    state,
  };
}

/** The answers and the staff's marks of the ended occurrences. */
export async function attendanceIndexOf(db: Db, ended: readonly EndedOccurrence[]): Promise<AttendanceIndex> {
  const ids = ended.map((o) => o.id);
  const [rsvps, marks] = await Promise.all([rsvpsOf(db, ids), marksOf(db, ids)]);
  return indexAttendance(rsvps, marks);
}

/** The ended occurrences of the last 8 weeks that count for the member (oldest first), and the rates. */
export async function memberAttendance(
  db: Db,
  member: BotMember,
  now: Date,
): Promise<MemberDetail['attendance']> {
  const since30 = new Date(now.getTime() - 30 * DAY_MS);
  const since8w = new Date(now.getTime() - 56 * DAY_MS);
  const ended = await endedOccurrences(db, { all: false, allianceIds: [member.allianceId] }, since8w);
  const idx = await attendanceIndexOf(db, ended);
  const att = attMember(member);
  const byId = new Map(ended.map((o) => [o.id, o]));
  const dots: AttendanceDot[] = [];
  for (const o of occurrencesFor(att, ended)) {
    const full = byId.get(o.id);
    if (!full || o.status !== 'done' || o.startsAt < since8w) continue;
    const state = cellState(att, o, idx);
    if (state !== 'notmember') dots.push(dotOf(full, state));
  }
  return {
    dots,
    rate30: attendanceRate(att, ended, idx, since30)?.rate ?? null,
    rate8w: attendanceRate(att, ended, idx, since8w)?.rate ?? null,
  };
}

/** The newest gift code results of the member's accounts. */
export async function memberGiftCodes(
  db: Db,
  fids: readonly string[],
): Promise<NonNullable<MemberDetail['giftCodes']>> {
  if (fids.length === 0) return [];
  const rows = await db
    .select()
    .from(giftCodeRedemptions)
    .where(inArray(giftCodeRedemptions.fid, [...fids]))
    .orderBy(desc(giftCodeRedemptions.updatedAt))
    .limit(DETAIL_ROWS);
  return rows.map((r) => ({
    code: r.code,
    fid: r.fid,
    status: r.status,
    updatedAt: r.updatedAt.toISOString(),
  }));
}
