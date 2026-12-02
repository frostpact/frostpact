import { and, asc, desc, eq, gte, inArray, isNull, lt, or } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { eventOccurrences, events, identities, members, playerAccounts } from '../../../core/db/schema.ts';
import type { GuildGateway } from '../../../core/gateway/types.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import { canManageEvents, type Actor, type Rank } from '../../../core/permissions.ts';
import type { MarkRow } from '../../events/attendanceRepo.ts';
import { occurrenceEnded, optionState } from '../../events/attendanceRules.ts';
import { toEvent, toOccurrence } from '../../events/eventRepo.ts';
import { customPreset } from '../../events/presets.ts';
import { nextStart } from '../../events/recurrence.ts';
import { answerOptions } from '../../events/render.ts';
import { eventsStrings } from '../../events/strings.ts';
import type {
  EventPreset,
  EventRow,
  OccurrenceRow,
  PresetRecurrence,
  Recurrence as BotRecurrence,
} from '../../events/types.ts';
import type { MemberStatus } from '../../members/types.ts';
import type {
  Alliance,
  AllianceEvent,
  AnswerCounts,
  AnswerKind,
  AttendanceState,
  EventDetail,
  EventListItem,
  EventPresetView,
  EventStatusFilter,
  Occurrence,
  OccurrencesPage,
  Recurrence,
} from '../api/types.ts';
import {
  attendanceKey,
  cellState,
  indexAttendance,
  type AttendanceIndex,
  type AttOccurrence,
} from '../attendance.ts';
import type { DirectorySnapshot } from '../directory.ts';
import { manageEvents } from '../verdicts.ts';
import { marksOf, rsvpsOf } from './attendanceData.ts';
import { personRef, readPeople, type People, type PeopleDeps } from './people.ts';

const DAY_MS = 86_400_000;
/** The next days of the list and of its week view, and of the event page. */
const LIST_DAYS = 7;
const DETAIL_DAYS = 14;
/** The ended or cancelled occurrences of the event page. */
const RECENT = 10;
/** A bound for the dates computed from a recurrence (a daily event has 14 in two weeks). */
const MAX_PROJECTED = 60;

/** A row of events with the time it was made (the EventRow of the bot has no createdAt). */
export interface EventRecord {
  event: EventRow;
  createdAt: Date;
}

export function apiRecurrence(r: BotRecurrence): Recurrence {
  switch (r.kind) {
    case 'once':
      return { kind: 'once' };
    case 'every_n_days':
      return { kind: 'every_n_days', days: r.intervalDays };
    case 'weekly':
      return { kind: 'weekly', weekdays: [...r.weekdays] };
  }
}

export function botRecurrence(r: Recurrence): BotRecurrence {
  switch (r.kind) {
    case 'once':
      return { kind: 'once' };
    case 'every_n_days':
      return { kind: 'every_n_days', intervalDays: r.days };
    case 'weekly':
      return { kind: 'weekly', weekdays: [...r.weekdays] };
  }
}

function presetRecurrence(r: PresetRecurrence): EventPresetView['recurrence'] {
  if (r.kind === 'weekly' && r.weekdays === null) return { kind: 'weekly', weekdays: null };
  return apiRecurrence(r.kind === 'weekly' ? { kind: 'weekly', weekdays: r.weekdays ?? [] } : r);
}

/** An event of the catalog as the API shows it (the catalog, and the catalog of Settings). */
export function presetView(
  p: EventPreset,
  key: string | null = p.key,
  name = p.name,
  description = p.description,
): EventPresetView {
  return {
    key,
    name,
    emoji: p.emoji,
    description,
    scope: p.scope,
    recurrence: presetRecurrence(p.defaultRecurrence),
    durationMinutes: p.durationMinutes,
    reminderOffsets: p.reminderOffsetsMin,
    postAheadHours: p.postAheadHours,
    rsvpOptions: p.rsvpOptions,
  };
}

/**
 * An event as the API shows it: its channel by the name on the server, its author from
 * `people` (readPeople with the createdBy of the events of the answer).
 */
export async function toApiEvent(
  rec: EventRecord,
  dir: DirectorySnapshot,
  gateway: () => Pick<GuildGateway, 'getChannel'>,
  people: People,
): Promise<AllianceEvent> {
  const e = rec.event;
  const channel = await gateway().getChannel(e.channelId);
  return {
    id: String(e.id),
    allianceId: e.allianceId === null ? null : String(e.allianceId),
    presetKey: e.presetKey,
    name: e.name,
    emoji: e.emoji,
    recurrence: apiRecurrence(e.recurrence),
    anchorAt: e.anchorAt.toISOString(),
    durationMinutes: e.durationMinutes,
    reminderOffsets: e.reminderOffsetsMin,
    postAheadHours: e.postAheadHours,
    mentionRole: e.mentionRole,
    rsvpOptions: e.rsvpOptions,
    channelName: channel?.name ?? 'deleted-channel',
    status: e.status,
    createdBy: personRef(e.createdBy, people, dir),
    createdAt: rec.createdAt.toISOString(),
  };
}

/** An occurrence of the bot with the answers its announcement shows. */
export function toApiOccurrence(event: EventRow, o: OccurrenceRow): Occurrence {
  return {
    id: String(o.id),
    eventId: String(event.id),
    startsAt: o.startsAt.toISOString(),
    status: o.status,
    options: [...answerOptions(event, o)],
  };
}

/** A future date of the recurrence that is not a row of the bot yet. */
export function projectedOccurrence(event: EventRow, startsAt: Date): Occurrence {
  return {
    id: null,
    eventId: String(event.id),
    startsAt: startsAt.toISOString(),
    status: 'projected',
    options: [...event.rsvpOptions],
  };
}

/**
 * The starts of an active event in [from, until), from now on, that are not rows yet: the bot makes the next row only
 * when the one before closes (`projected`).
 */
export function projections(
  event: EventRow,
  rows: readonly OccurrenceRow[],
  from: Date,
  until: Date,
  now: Date,
  max = MAX_PROJECTED,
): Date[] {
  if (event.status !== 'active') return [];
  const known = new Set(rows.map((o) => o.startsAt.getTime()));
  const out: Date[] = [];
  let cursor = new Date(Math.max(from.getTime(), now.getTime()) - 1);
  for (let turn = 0; turn < MAX_PROJECTED && out.length < max; turn++) {
    const next = nextStart(event, cursor);
    if (!next || next.getTime() >= until.getTime()) break;
    if (!known.has(next.getTime())) out.push(next);
    cursor = next;
  }
  return out;
}

/** A member as the attendance of an occurrence needs them, with the nickname of the main account. */
export interface Person {
  identityId: IdentityId;
  /** Null for a member without Discord (a portal member). */
  discordUserId: string | null;
  allianceId: number;
  rank: Rank;
  status: MemberStatus;
  approvedAt: Date | null;
  nickname: string | null;
}

/** The approved members and the members gone since, of the alliances given (of every alliance when null). */
export async function peopleOf(db: Db, allianceIds: readonly number[] | null): Promise<Person[]> {
  if (allianceIds !== null && allianceIds.length === 0) return [];
  return db
    .select({
      identityId: members.identityId,
      discordUserId: identities.discordUserId,
      allianceId: members.allianceId,
      rank: members.rank,
      status: members.status,
      approvedAt: members.approvedAt,
      nickname: playerAccounts.nickname,
    })
    .from(members)
    .leftJoin(identities, eq(identities.id, members.identityId))
    .leftJoin(
      playerAccounts,
      and(eq(playerAccounts.identityId, members.identityId), eq(playerAccounts.kind, 'main')),
    )
    .where(
      and(
        inArray(members.status, ['approved', 'left']),
        allianceIds === null ? undefined : inArray(members.allianceId, [...allianceIds]),
      ),
    );
}

/** The answers and the staff's marks of some occurrences. */
export interface Answers {
  idx: AttendanceIndex;
  marks: Map<string, MarkRow>;
}

export async function answersOf(db: Db, occurrenceIds: readonly number[]): Promise<Answers> {
  const [rsvps, marks] = await Promise.all([rsvpsOf(db, occurrenceIds), marksOf(db, occurrenceIds)]);
  return {
    idx: indexAttendance(rsvps, marks),
    marks: new Map(marks.map((m) => [attendanceKey(m.occurrenceId, m.identityId), m])),
  };
}

/** An occurrence for cellState: one announced and past its end is ended, as for AttendanceService. */
export function attOccurrence(event: EventRow, o: OccurrenceRow, now: Date): AttOccurrence {
  return {
    id: o.id,
    eventId: event.id,
    allianceId: event.allianceId,
    startsAt: o.startsAt,
    status: occurrenceEnded(event, o, now) ? 'done' : o.status,
  };
}

/** One person at one occurrence: the answer, what the dot shows, the staff's mark. */
export interface Attendee {
  person: Person;
  option: string | null;
  answer: AnswerKind;
  attendance: AttendanceState;
  mark: MarkRow | null;
}

/**
 * The people of an occurrence (summarize): the approved members of the event's alliance, of every
 * alliance for a state event, who were members when it started, and those gone since who
 * answered it or were marked. Attendance follows the member's current alliance: a member moved to
 * another alliance since is not one of the people of the old alliance's occurrences; a mark already saved for them
 * stays in event_attendance (Mark from answers keeps it) without showing here.
 */
export function attendeesOf(
  event: EventRow,
  o: OccurrenceRow,
  people: readonly Person[],
  answers: Answers,
  now: Date,
): Attendee[] {
  const occ = attOccurrence(event, o, now);
  const out: Attendee[] = [];
  for (const p of people) {
    if (event.allianceId !== null && p.allianceId !== event.allianceId) continue;
    const member = { id: p.identityId, allianceId: p.allianceId, status: p.status, approvedAt: p.approvedAt };
    const attendance = cellState(member, occ, answers.idx);
    if (attendance === 'notmember') continue;
    const key = attendanceKey(o.id, p.identityId);
    const option = answers.idx.rsvp.get(key) ?? null;
    const mark = answers.marks.get(key) ?? null;
    if (p.status === 'left' && option === null && mark === null) continue;
    out.push({
      person: p,
      option,
      answer: option === null ? 'noanswer' : optionState(option),
      attendance,
      mark,
    });
  }
  return out;
}

export function answerCounts(attendees: readonly Attendee[]): AnswerCounts {
  const counts: AnswerCounts = { going: 0, maybe: 0, notgoing: 0, noanswer: 0 };
  for (const a of attendees) counts[a.answer]++;
  return counts;
}

/**
 * An active repeating event with no occurrence queued, scheduled or announced: the bot will not announce it again,
 * while the dates computed from its recurrence would hide it. An edit saved
 * as it is makes the next occurrence.
 */
export function isStalled(event: Pick<EventRow, 'status' | 'recurrence'>, hasOpen: boolean): boolean {
  return event.status === 'active' && event.recurrence.kind !== 'once' && !hasOpen;
}

/** The events among these with an occurrence queued (scheduled or announced). */
export async function withOpenOccurrence(db: Db, eventIds: readonly number[]): Promise<Set<number>> {
  if (eventIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ eventId: eventOccurrences.eventId })
    .from(eventOccurrences)
    .where(
      and(
        inArray(eventOccurrences.eventId, [...eventIds]),
        inArray(eventOccurrences.status, ['scheduled', 'posted']),
      ),
    );
  return new Set(rows.map((r) => r.eventId));
}

const startOfDay = (at: Date) => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
const byStart = (a: Occurrence, b: Occurrence) => a.startsAt.localeCompare(b.startsAt);
const isOpen = (o: OccurrenceRow) => o.status === 'scheduled' || o.status === 'posted';

/**
 * The events, one event with its occurrences, the catalog. Read-only queries;
 * every change goes through EventService. State events are open to the whole staff; `manage` says who may
 * change them.
 */
export class EventsReader {
  private readonly db: Db;
  private readonly people: PeopleDeps;
  private readonly gateway: () => Pick<GuildGateway, 'getChannel'>;

  constructor(deps: PeopleDeps & { gateway: () => Pick<GuildGateway, 'getChannel'> }) {
    this.db = deps.db;
    this.people = { db: deps.db, identities: deps.identities };
    this.gateway = deps.gateway;
  }

  async get(id: number): Promise<EventRecord | null> {
    const [row] = await this.db.select().from(events).where(eq(events.id, id));
    return row ? { event: toEvent(row), createdAt: row.createdAt } : null;
  }

  /** The event as the API shows it. */
  async apiEvent(rec: EventRecord, dir: DirectorySnapshot): Promise<AllianceEvent> {
    return toApiEvent(rec, dir, this.gateway, await readPeople(this.people, [rec.event.createdBy]));
  }

  /**
   * The events of the alliances given and, with `state`, the state events; active first, then by the next
   * start. `upcoming` are the rows and the computed dates of the next 7 days from the start of today (UTC).
   */
  async list(
    actor: Actor,
    sel: { allianceIds: readonly number[]; state: boolean },
    status: EventStatusFilter,
    alliances: readonly Alliance[],
    dir: DirectorySnapshot,
    now: Date,
  ): Promise<EventListItem[]> {
    const groups = [
      sel.state ? isNull(events.allianceId) : undefined,
      sel.allianceIds.length > 0 ? inArray(events.allianceId, [...sel.allianceIds]) : undefined,
    ].filter((g) => g !== undefined);
    if (groups.length === 0) return [];
    const rows = await this.db
      .select()
      .from(events)
      .where(and(or(...groups), status === 'all' ? undefined : eq(events.status, status)))
      .orderBy(asc(events.id));
    if (rows.length === 0) return [];
    const recs = rows.map((r) => ({ event: toEvent(r), createdAt: r.createdAt }));
    const from = startOfDay(now);
    const until = new Date(from.getTime() + LIST_DAYS * DAY_MS);
    const occurrences = (
      await this.db
        .select()
        .from(eventOccurrences)
        .where(
          and(
            inArray(
              eventOccurrences.eventId,
              recs.map((r) => r.event.id),
            ),
            or(
              and(gte(eventOccurrences.startsAt, from), lt(eventOccurrences.startsAt, until)),
              and(
                inArray(eventOccurrences.status, ['scheduled', 'posted']),
                gte(eventOccurrences.startsAt, now),
              ),
            ),
          ),
        )
    ).map(toOccurrence);
    const nextRows = new Map<number, OccurrenceRow>();
    for (const o of occurrences.filter((x) => isOpen(x) && x.startsAt > now)) {
      const known = nextRows.get(o.eventId);
      if (!known || o.startsAt < known.startsAt) nextRows.set(o.eventId, o);
    }
    const counted = [...nextRows.values()];
    const stateEvents = recs.some((r) => r.event.allianceId === null && nextRows.has(r.event.id));
    const people = await peopleOf(
      this.db,
      stateEvents ? null : [...new Set(recs.map((r) => r.event.allianceId ?? 0))],
    );
    const answers = await answersOf(
      this.db,
      counted.map((o) => o.id),
    );
    const queued = await withOpenOccurrence(
      this.db,
      recs.map((r) => r.event.id),
    );
    const authors = await readPeople(
      this.people,
      recs.map((r) => r.event.createdBy),
    );
    const items: EventListItem[] = [];
    for (const rec of recs) {
      const e = rec.event;
      const mine = occurrences.filter((o) => o.eventId === e.id);
      const upcoming = [
        ...mine.filter((o) => o.startsAt >= from && o.startsAt < until).map((o) => toApiOccurrence(e, o)),
        ...projections(e, mine, from, until, now).map((d) => projectedOccurrence(e, d)),
      ].sort(byStart);
      const nextRow = nextRows.get(e.id);
      const first = nextRow
        ? undefined
        : projections(e, mine, now, new Date(now.getTime() + 400 * DAY_MS), now, 1)[0];
      items.push({
        event: await toApiEvent(rec, dir, this.gateway, authors),
        alliance: alliances.find((a) => a.id === String(e.allianceId)) ?? null,
        next: nextRow ? toApiOccurrence(e, nextRow) : first ? projectedOccurrence(e, first) : null,
        nextCounts: nextRow ? answerCounts(attendeesOf(e, nextRow, people, answers, now)) : null,
        upcoming,
        manage: manageEvents(actor, e.allianceId),
        stalled: isStalled(e, queued.has(e.id)),
      });
    }
    const nextAt = (i: EventListItem) => i.next?.startsAt ?? '9999';
    return items.sort(
      (a, b) =>
        (a.event.status === b.event.status ? 0 : a.event.status === 'active' ? -1 : 1) ||
        nextAt(a).localeCompare(nextAt(b)) ||
        Number(a.event.id) - Number(b.event.id),
    );
  }

  /**
   * The event, its open occurrences and the computed dates of the next 14 days, the last 10 ended or cancelled
   * with their answers and marks.
   */
  async detail(
    actor: Actor,
    rec: EventRecord,
    alliances: readonly Alliance[],
    dir: DirectorySnapshot,
    now: Date,
  ): Promise<EventDetail> {
    const e = rec.event;
    const rows = (
      await this.db
        .select()
        .from(eventOccurrences)
        .where(eq(eventOccurrences.eventId, e.id))
        .orderBy(asc(eventOccurrences.startsAt))
    ).map(toOccurrence);
    const until = new Date(now.getTime() + DETAIL_DAYS * DAY_MS);
    const ended = (o: OccurrenceRow) => occurrenceEnded(e, o, now);
    const upcoming = [
      ...rows.filter((o) => isOpen(o) && !ended(o)).map((o) => toApiOccurrence(e, o)),
      ...projections(e, rows, now, until, now).map((d) => projectedOccurrence(e, d)),
    ].sort(byStart);
    const recent = rows
      .filter((o) => o.status === 'skipped' || ended(o))
      .sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime())
      .slice(0, RECENT);
    const people = await peopleOf(this.db, e.allianceId === null ? null : [e.allianceId]);
    const answers = await answersOf(
      this.db,
      recent.map((o) => o.id),
    );
    return {
      event: await this.apiEvent(rec, dir),
      alliance: alliances.find((a) => a.id === String(e.allianceId)) ?? null,
      upcoming,
      recent: recent.map((o) => {
        const attendees = attendeesOf(e, o, people, answers, now);
        return {
          occurrence: toApiOccurrence(e, o),
          counts: answerCounts(attendees),
          marked: attendees.some((a) => a.mark !== null),
          present: attendees.filter((a) => a.attendance === 'present').length,
        };
      }),
      ended: rows.filter(ended).length,
      manage: manageEvents(actor, e.allianceId),
      stalled: isStalled(e, rows.some(isOpen)),
    };
  }

  /** The occurrences of an event before a time, newest first; `next` is the `before` of the page after. */
  async occurrences(event: EventRow, before: Date | undefined, limit: number): Promise<OccurrencesPage> {
    const rows = (
      await this.db
        .select()
        .from(eventOccurrences)
        .where(
          and(
            eq(eventOccurrences.eventId, event.id),
            before === undefined ? undefined : lt(eventOccurrences.startsAt, before),
          ),
        )
        .orderBy(desc(eventOccurrences.startsAt))
        .limit(limit + 1)
    ).map(toOccurrence);
    const page = rows.slice(0, limit);
    return {
      occurrences: page.map((o) => toApiOccurrence(event, o)),
      next: rows.length > limit ? (page.at(-1)?.startsAt.toISOString() ?? null) : null,
    };
  }

  /**
   * The catalog as the wizard offers it (WizardService.choices): the custom events first, the alliance presets to
   * the staff, the state presets to the Admins.
   */
  presets(actor: Actor, presets: readonly EventPreset[]): EventPresetView[] {
    const alliance = actor.isAdmin || (actor.allianceId !== null && canManageEvents(actor, actor.allianceId));
    const state = canManageEvents(actor, null);
    const s = eventsStrings;
    return [
      ...(alliance
        ? [presetView(customPreset('alliance'), null, s.customChoice, s.customChoiceDescription)]
        : []),
      ...(state
        ? [presetView(customPreset('state'), null, s.customStateChoice, s.customStateChoiceDescription)]
        : []),
      ...presets.filter((p) => (p.scope === 'alliance' ? alliance : state)).map((p) => presetView(p)),
    ];
  }
}
