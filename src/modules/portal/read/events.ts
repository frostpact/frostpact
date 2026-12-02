import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { alliances, eventOccurrences, eventRsvps, events } from '../../../core/db/schema.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import { toEvent, toOccurrence } from '../../events/eventRepo.ts';
import { answerOptions } from '../../events/render.ts';
import type { EventRow, OccurrenceRow, Recurrence } from '../../events/types.ts';
import type { PortalEvent, PortalRecurrence } from '../api/types.ts';

const HOUR_MS = 3_600_000;
/** More than a phone shows: each event has one open occurrence at a time. */
export const MAX_EVENTS = 50;

export function toPortalRecurrence(r: Recurrence): PortalRecurrence {
  switch (r.kind) {
    case 'once':
      return { kind: 'once' };
    case 'every_n_days':
      return { kind: 'every_n_days', intervalDays: r.intervalDays };
    case 'weekly':
      return { kind: 'weekly', weekdays: [...r.weekdays] };
  }
}

export function toPortalEvent(
  event: EventRow,
  o: OccurrenceRow,
  tag: string | null,
  counts: ReadonlyMap<string, number>,
  mine: string | null,
): PortalEvent {
  const options = [...answerOptions(event, o)];
  return {
    occurrenceId: String(o.id),
    eventId: String(event.id),
    name: event.name,
    emoji: event.emoji,
    allianceTag: event.allianceId === null ? null : tag,
    startsAt: o.startsAt.toISOString(),
    durationMinutes: event.durationMinutes,
    recurrence: toPortalRecurrence(event.recurrence),
    status: o.status === 'posted' ? 'posted' : 'scheduled',
    answersFrom:
      o.status === 'posted'
        ? null
        : new Date(o.startsAt.getTime() - event.postAheadHours * HOUR_MS).toISOString(),
    options,
    counts: options.map((option) => counts.get(`${o.id}:${option}`) ?? 0),
    mine,
  };
}

/**
 * The open occurrences a member sees on Discord, of their alliance and of the state, soonest
 * first, with the counts of the answers and the answer of the person. Open = scheduled or posted: a posted one stays
 * until its closing, 30 minutes after the end, and takes answers until then (the rule of RsvpService).
 */
export async function readPortalEvents(
  db: Db,
  q: { allianceId: number; viewer: IdentityId; occurrenceId?: number },
): Promise<PortalEvent[]> {
  const rows = await db
    .select({ occurrence: eventOccurrences, event: events, tag: alliances.tag })
    .from(eventOccurrences)
    .innerJoin(events, eq(events.id, eventOccurrences.eventId))
    .leftJoin(alliances, eq(alliances.id, events.allianceId))
    .where(
      and(
        inArray(eventOccurrences.status, ['scheduled', 'posted']),
        or(isNull(events.allianceId), eq(events.allianceId, q.allianceId)),
        q.occurrenceId === undefined ? undefined : eq(eventOccurrences.id, q.occurrenceId),
      ),
    )
    .orderBy(asc(eventOccurrences.startsAt), asc(eventOccurrences.id))
    .limit(MAX_EVENTS);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.occurrence.id);
  const [counts, mine] = await Promise.all([
    db
      .select({ id: eventRsvps.occurrenceId, option: eventRsvps.option, n: sql<number>`count(*)::int` })
      .from(eventRsvps)
      .where(inArray(eventRsvps.occurrenceId, ids))
      .groupBy(eventRsvps.occurrenceId, eventRsvps.option),
    db
      .select({ id: eventRsvps.occurrenceId, option: eventRsvps.option })
      .from(eventRsvps)
      .where(and(inArray(eventRsvps.occurrenceId, ids), eq(eventRsvps.identityId, q.viewer))),
  ]);
  const countOf = new Map(counts.map((c) => [`${c.id}:${c.option}`, c.n]));
  const mineOf = new Map(mine.map((m) => [m.id, m.option]));
  return rows.map((r) =>
    toPortalEvent(
      toEvent(r.event),
      toOccurrence(r.occurrence),
      r.tag,
      countOf,
      mineOf.get(r.occurrence.id) ?? null,
    ),
  );
}

/** The occurrences of these Discord messages: the announcements the chat shows with the answers. */
export async function announcementsOf(
  db: Db,
  discordMessageIds: readonly string[],
): Promise<Map<string, number>> {
  if (discordMessageIds.length === 0) return new Map();
  const rows = await db
    .select({ id: eventOccurrences.id, messageId: eventOccurrences.messageId })
    .from(eventOccurrences)
    .where(inArray(eventOccurrences.messageId, [...discordMessageIds]));
  return new Map(rows.flatMap((r) => (r.messageId === null ? [] : [[r.messageId, r.id] as const])));
}

/**
 * The occurrence is of the alliance of the member or of the state, whatever its status: a closed one
 * reaches RsvpService, which answers `events.closed`; one of another alliance is a 404.
 */
export async function occurrenceInScope(db: Db, occurrenceId: number, allianceId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: eventOccurrences.id })
    .from(eventOccurrences)
    .innerJoin(events, eq(events.id, eventOccurrences.eventId))
    .where(
      and(
        eq(eventOccurrences.id, occurrenceId),
        or(isNull(events.allianceId), eq(events.allianceId, allianceId)),
      ),
    );
  return row !== undefined;
}
