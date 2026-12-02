import { and, asc, eq, gte, inArray, isNull, lte, or } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { eventOccurrences, events } from '../../../core/db/schema.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import { rankLevel, type Actor } from '../../../core/permissions.ts';
import { occurrenceEnded } from '../../events/attendanceRules.ts';
import { toEvent, toOccurrence } from '../../events/eventRepo.ts';
import type { EventRow, OccurrenceRow } from '../../events/types.ts';
import type {
  AttendanceCell,
  AttendanceColumn,
  AttendanceMatrix,
  AttendancePeriod,
  AttendanceRow,
  OccurrenceDetail,
  PersonRow,
} from '../api/types.ts';
import { cellState } from '../attendance.ts';
import type { DirectorySnapshot } from '../directory.ts';
import type { ViewScope } from '../scope.ts';
import { markVerdict } from '../verdicts.ts';
import {
  answerCounts,
  answersOf,
  attendeesOf,
  attOccurrence,
  peopleOf,
  projectedOccurrence,
  projections,
  toApiEvent,
  toApiOccurrence,
  type Attendee,
  type EventRecord,
} from './events.ts';
import { displayName, personRef, readPeople, type People, type PeopleDeps } from './people.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** The upcoming occurrences shown after the ended ones in the matrix: the next 7 days. */
const UPCOMING_DAYS = 7;
const PERIOD_WEEKS: Record<AttendancePeriod, number> = { '4w': 4, '8w': 8 };
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

/**
 * A person of an occurrence as the occurrence page shows them (`PersonRow`); `people` names who
 * marked them.
 */
export function toPersonRow(a: Attendee, dir: DirectorySnapshot, people: People): PersonRow {
  const p = a.person;
  const person = { id: p.identityId, discordUserId: p.discordUserId };
  return {
    memberId: p.identityId,
    nickname: p.nickname ?? displayName(person, dir, null),
    discordName: displayName(person, dir, p.nickname),
    rank: a.person.rank,
    option: a.option,
    answer: a.answer,
    attendance: a.attendance,
    mark: a.mark && {
      present: a.mark.present,
      markedBy: personRef(a.mark.markedBy, people, dir),
      markedAt: a.mark.markedAt.toISOString(),
    },
  };
}

/** The order of the people: higher rank first, then by nickname. */
const byRankThenName = (a: Pick<PersonRow, 'rank' | 'nickname'>, b: Pick<PersonRow, 'rank' | 'nickname'>) =>
  rankLevel(b.rank) - rankLevel(a.rank) || collator.compare(a.nickname, b.nickname);

/** One column of the matrix: an occurrence of the bot, or a date the recurrence gives. */
interface MatrixColumn {
  event: EventRow;
  row: OccurrenceRow | null;
  startsAt: Date;
}

/**
 * The people of one occurrence with their answers and the staff's marks,
 * and the matrix of the members of an alliance over the occurrences of a period. A state event is open to the whole
 * staff with the members of every alliance; its marks are the Admins' (`markable`).
 */
export class AttendanceReader {
  private readonly db: Db;
  private readonly people: PeopleDeps;
  private readonly gateway: Parameters<typeof toApiEvent>[2];

  constructor(deps: PeopleDeps & { gateway: Parameters<typeof toApiEvent>[2] }) {
    this.db = deps.db;
    this.people = { db: deps.db, identities: deps.identities };
    this.gateway = deps.gateway;
  }

  /** The occurrence and its event; null when either is gone. */
  async find(occurrenceId: number): Promise<{ rec: EventRecord; occurrence: OccurrenceRow } | null> {
    const [row] = await this.db
      .select({ occurrence: eventOccurrences, event: events })
      .from(eventOccurrences)
      .innerJoin(events, eq(events.id, eventOccurrences.eventId))
      .where(eq(eventOccurrences.id, occurrenceId));
    if (!row) return null;
    return {
      rec: { event: toEvent(row.event), createdAt: row.event.createdAt },
      occurrence: toOccurrence(row.occurrence),
    };
  }

  /** The people of the event's alliance (of every alliance for a state event), by rank then nickname. */
  async occurrence(
    actor: Actor,
    rec: EventRecord,
    o: OccurrenceRow,
    dir: DirectorySnapshot,
    now: Date,
  ): Promise<OccurrenceDetail> {
    const e = rec.event;
    const attendees = await this.attendees(e, o, now);
    // The author of the event and every staff member who marked someone: one read.
    const named = await readPeople(this.people, [
      e.createdBy,
      ...attendees.map((a) => a.mark?.markedBy ?? null),
    ]);
    const people = attendees.map((a) => toPersonRow(a, dir, named)).sort(byRankThenName);
    const present = people.filter((p) => p.attendance === 'present').length;
    const absent = people.filter((p) => p.attendance === 'absent').length;
    return {
      event: await toApiEvent(rec, dir, this.gateway, named),
      occurrence: toApiOccurrence(e, o),
      postAt: new Date(o.startsAt.getTime() - e.postAheadHours * HOUR_MS).toISOString(),
      ended: occurrenceEnded(e, o, now),
      people,
      counts: answerCounts(attendees),
      present,
      absent,
      unmarked: people.length - present - absent,
      marked: people.some((p) => p.mark !== null),
      markable: markVerdict(actor, e, o, now),
    };
  }

  /** The row of one person after a mark; null when the person is not one of the occurrence. */
  async person(
    rec: EventRecord,
    o: OccurrenceRow,
    memberId: IdentityId,
    dir: DirectorySnapshot,
    now: Date,
  ): Promise<PersonRow | null> {
    const found = (await this.attendees(rec.event, o, now)).find((a) => a.person.identityId === memberId);
    if (!found) return null;
    return toPersonRow(found, dir, await readPeople(this.people, [found.mark?.markedBy ?? null]));
  }

  /**
   * The approved members of the alliances in scope (of the event's alliance when an alliance event is chosen) over
   * the occurrences of the period and of the next 7 days, oldest first. A cell of an event of another alliance is
   * `na`, a cancelled one `cancelled`; the rate counts the ended occurrences the member could attend.
   */
  async matrix(
    actor: Actor,
    scope: ViewScope,
    only: EventRecord | null,
    period: AttendancePeriod,
    dir: DirectorySnapshot,
    now: Date,
  ): Promise<AttendanceMatrix> {
    const since = new Date(now.getTime() - PERIOD_WEEKS[period] * 7 * DAY_MS);
    const until = new Date(now.getTime() + UPCOMING_DAYS * DAY_MS);
    const recs = only ? [only.event] : await this.eventsOf(scope);
    const rows = recs.length
      ? (
          await this.db
            .select()
            .from(eventOccurrences)
            .where(
              and(
                inArray(
                  eventOccurrences.eventId,
                  recs.map((e) => e.id),
                ),
                gte(eventOccurrences.startsAt, since),
                lte(eventOccurrences.startsAt, until),
              ),
            )
            .orderBy(asc(eventOccurrences.startsAt))
        ).map(toOccurrence)
      : [];
    const cols: MatrixColumn[] = [];
    for (const e of recs) {
      const mine = rows.filter((o) => o.eventId === e.id);
      for (const o of mine) cols.push({ event: e, row: o, startsAt: o.startsAt });
      for (const d of projections(e, mine, now, new Date(until.getTime() + 1), now)) {
        cols.push({ event: e, row: null, startsAt: d });
      }
    }
    cols.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.event.id - b.event.id);
    const allianceIds = only && only.event.allianceId !== null ? [only.event.allianceId] : scope.allianceIds;
    const members = (await peopleOf(this.db, allianceIds)).filter((p) => p.status === 'approved');
    const answers = await answersOf(
      this.db,
      rows.map((o) => o.id),
    );
    const marked = new Set([...answers.marks.values()].map((m) => m.occurrenceId));
    const columns: AttendanceColumn[] = cols.map(({ event, row, startsAt }) => {
      const ended = row !== null && occurrenceEnded(event, row, now);
      const cancelled = row?.status === 'skipped';
      return {
        key: row ? String(row.id) : `${event.id}@${startsAt.toISOString()}`,
        occurrence: row ? toApiOccurrence(event, row) : projectedOccurrence(event, startsAt),
        eventId: String(event.id),
        eventName: event.name,
        emoji: event.emoji,
        ended,
        cancelled,
        upcoming: !ended && !cancelled,
        marked: row !== null && marked.has(row.id),
        markable: markVerdict(actor, event, row, now),
      };
    });
    const matrixRows: AttendanceRow[] = members.map((p) => {
      const member = {
        id: p.identityId,
        allianceId: p.allianceId,
        status: p.status,
        approvedAt: p.approvedAt,
      };
      let attended = 0;
      let counted = 0;
      let endedHere = 0;
      const cells: AttendanceCell[] = cols.map(({ event, row, startsAt }, i) => {
        if (event.allianceId !== null && event.allianceId !== p.allianceId) return 'na';
        if (columns[i]?.cancelled) return 'cancelled';
        const occ = row
          ? attOccurrence(event, row, now)
          : {
              id: 0,
              eventId: event.id,
              allianceId: event.allianceId,
              startsAt,
              status: 'scheduled' as const,
            };
        const state = cellState(member, occ, answers.idx);
        if (columns[i]?.ended) {
          endedHere++;
          if (state !== 'notmember') {
            counted++;
            if (state === 'present' || state === 'going') attended++;
          }
        }
        return state;
      });
      return {
        memberId: p.identityId,
        nickname: p.nickname ?? displayName({ id: p.identityId, discordUserId: p.discordUserId }, dir, null),
        rank: p.rank,
        allianceId: String(p.allianceId),
        rate: counted > 0 ? (attended / counted) * 100 : null,
        attended,
        counted,
        joinedMidPeriod: counted < endedHere,
        cells,
      };
    });
    const rates = matrixRows.map((r) => r.rate).filter((r): r is number => r !== null);
    return {
      period,
      columns,
      // The web sorts and filters again (rank, name, rate); this is the order of the first draw.
      rows: matrixRows.sort(byRankThenName),
      kpis: {
        avgRate: rates.length > 0 ? rates.reduce((n, r) => n + r, 0) / rates.length : null,
        perfect: rates.filter((r) => r >= 99.95).length,
        low: rates.filter((r) => r < 40).length,
        unmarkedEnded: columns.filter((c) => c.ended && !c.cancelled && !c.marked).length,
      },
    };
  }

  private async attendees(e: EventRow, o: OccurrenceRow, now: Date): Promise<Attendee[]> {
    const people = await peopleOf(this.db, e.allianceId === null ? null : [e.allianceId]);
    return attendeesOf(e, o, people, await answersOf(this.db, [o.id]), now);
  }

  /** The events of the alliances in scope and the state events. */
  private async eventsOf(scope: ViewScope): Promise<EventRow[]> {
    const rows = await this.db
      .select()
      .from(events)
      .where(
        scope.allianceIds.length > 0
          ? or(isNull(events.allianceId), inArray(events.allianceId, scope.allianceIds))
          : isNull(events.allianceId),
      )
      .orderBy(asc(events.id));
    return rows.map(toEvent);
  }
}
