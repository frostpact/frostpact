import { and, desc, eq, gte, inArray, isNull, or } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import { eventAttendance, eventOccurrences, eventRsvps, events } from '../../../core/db/schema.ts';
import type { MarkRow } from '../../events/attendanceRepo.ts';
import type { AttOccurrence } from '../attendance.ts';
import type { ViewScope } from '../scope.ts';

/** An ended occurrence with the name of its event, for the dots. */
export type EndedOccurrence = AttOccurrence & { name: string };

export interface RsvpRow {
  occurrenceId: number;
  identityId: IdentityId;
  option: string;
}

/**
 * Ended occurrences of the alliances in scope and of the state events: every one since `since`, plus the last 8 of
 * each group for the dots, read through the unique index (event_id, starts_at). The overview,
 * the members list and the member page read them from here.
 */
export async function endedOccurrences(db: Db, scope: ViewScope, since: Date): Promise<EndedOccurrence[]> {
  const select = {
    id: eventOccurrences.id,
    eventId: eventOccurrences.eventId,
    allianceId: events.allianceId,
    startsAt: eventOccurrences.startsAt,
    status: eventOccurrences.status,
    name: events.name,
  };
  const base = () =>
    db.select(select).from(eventOccurrences).innerJoin(events, eq(events.id, eventOccurrences.eventId));
  const done = eq(eventOccurrences.status, 'done');
  const ofScope =
    scope.allianceIds.length > 0
      ? or(isNull(events.allianceId), inArray(events.allianceId, scope.allianceIds))
      : isNull(events.allianceId);
  const recent = await base().where(and(done, ofScope, gte(eventOccurrences.startsAt, since)));
  const groups: (number | null)[] = [null, ...scope.allianceIds];
  const lastEight = await Promise.all(
    groups.map((g) =>
      base()
        .where(and(done, g === null ? isNull(events.allianceId) : eq(events.allianceId, g)))
        .orderBy(desc(eventOccurrences.startsAt))
        .limit(8),
    ),
  );
  const byId = new Map([...recent, ...lastEight.flat()].map((o) => [o.id, o]));
  return [...byId.values()];
}

/** The answers given to the occurrences (primary key occurrence_id, identity_id). */
export async function rsvpsOf(db: Db, occurrenceIds: readonly number[]): Promise<RsvpRow[]> {
  if (occurrenceIds.length === 0) return [];
  const rows = await db
    .select()
    .from(eventRsvps)
    .where(inArray(eventRsvps.occurrenceId, [...occurrenceIds]));
  return rows.map((r) => ({ occurrenceId: r.occurrenceId, identityId: r.identityId, option: r.option }));
}

/** The staff's marks of the occurrences (primary key occurrence_id, identity_id). */
export async function marksOf(db: Db, occurrenceIds: readonly number[]): Promise<MarkRow[]> {
  if (occurrenceIds.length === 0) return [];
  const rows = await db
    .select()
    .from(eventAttendance)
    .where(inArray(eventAttendance.occurrenceId, [...occurrenceIds]));
  return rows.map((r) => ({
    occurrenceId: r.occurrenceId,
    identityId: r.identityId,
    present: r.present,
    markedBy: r.markedBy,
    markedAt: r.markedAt,
  }));
}
