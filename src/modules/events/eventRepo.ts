import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { eventOccurrences, eventRsvps, events, identities, playerAccounts } from '../../core/db/schema.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import { LockGate } from './lockGate.ts';
import type {
  EventRow,
  EventStatus,
  NewEvent,
  OccurrenceRow,
  OccurrenceStatus,
  Recurrence,
} from './types.ts';

export interface EventPatch {
  name?: string;
  emoji?: string;
  recurrence?: Recurrence;
  anchorAt?: Date;
  durationMinutes?: number;
  reminderOffsetsMin?: number[];
  postAheadHours?: number;
  mentionRole?: boolean;
  /** Empty: no answer buttons. */
  rsvpOptions?: string[];
  status?: EventStatus;
  channelId?: string;
}

export interface Answer {
  identityId: IdentityId;
  discordUserId: string | null;
  /** The nickname of the person's main account, null when they have none. */
  nickname: string | null;
  option: string;
  updatedAt: Date;
}

const OPEN: OccurrenceStatus[] = ['scheduled', 'posted'];

/** The first key of the advisory locks of the events; the second is the event id. */
const EVENT_LOCK = 20_261_125;

/** How many events can hold their lock at once: lower than the connections of the pool (10, createDb). */
export const EVENT_LOCKS_AT_ONCE = 3;

export class EventRepo {
  private readonly db: Db;
  private readonly gate = new LockGate(EVENT_LOCKS_AT_ONCE);

  constructor(db: Db) {
    this.db = db;
  }

  async insertEvent(input: NewEvent & { channelId: string; createdBy: IdentityId }): Promise<EventRow> {
    const [row] = await this.db
      .insert(events)
      .values({
        allianceId: input.allianceId,
        presetKey: input.presetKey,
        name: input.name,
        emoji: input.emoji,
        ...recurrenceColumns(input.recurrence),
        anchorAt: input.startsAt,
        durationMinutes: input.durationMinutes,
        reminderOffsetsMin: input.reminderOffsetsMin,
        postAheadHours: input.postAheadHours,
        mentionRole: input.mentionRole,
        rsvpOptions: input.rsvpOptions.length > 0 ? input.rsvpOptions : null,
        channelId: input.channelId,
        createdBy: input.createdBy,
      })
      .returning();
    if (!row) throw new Error('could not create the event');
    return toEvent(row);
  }

  /**
   * Runs `work` holding the lock of one event (pg_advisory_xact_lock), so the actions that decide its next occurrence,
   * an edit, a pause and the closing job, run one at a time (reproduced in races.test.ts). The
   * lock lives in a transaction of its own and ends with `work`; the work runs on the pool, outside that transaction,
   * so its writes are not rolled back together. Nothing in `work` should wait for Discord.
   *
   * The actions first wait in line in the process (LockGate): the ones on one event do not hold a connection while
   * they wait, and at most EVENT_LOCKS_AT_ONCE events hold their lock at once, so the pool (10) keeps connections for
   * the work. The database lock still keeps the actions apart across repositories and processes.
   */
  async withEventLock<T>(eventId: number, work: () => Promise<T>): Promise<T> {
    return this.gate.run(eventId, () =>
      this.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(${EVENT_LOCK}, ${eventId})`);
        return work();
      }),
    );
  }

  async getEvent(id: number): Promise<EventRow | null> {
    const [row] = await this.db.select().from(events).where(eq(events.id, id));
    return row ? toEvent(row) : null;
  }

  /** 'all', the events of one alliance, or (null) the state events; oldest first. */
  async listEvents(scope: number | null | 'all'): Promise<EventRow[]> {
    const where =
      scope === 'all' ? undefined : scope === null ? isNull(events.allianceId) : eq(events.allianceId, scope);
    const rows = await this.db.select().from(events).where(where).orderBy(asc(events.id));
    return rows.map(toEvent);
  }

  async updateEvent(id: number, patch: EventPatch): Promise<EventRow | null> {
    const { recurrence, rsvpOptions, ...rest } = patch;
    const [row] = await this.db
      .update(events)
      .set({
        ...rest,
        ...(recurrence ? recurrenceColumns(recurrence) : {}),
        ...(rsvpOptions !== undefined && { rsvpOptions: rsvpOptions.length > 0 ? rsvpOptions : null }),
      })
      .where(eq(events.id, id))
      .returning();
    return row ? toEvent(row) : null;
  }

  async deleteEvent(id: number): Promise<void> {
    await this.db.delete(events).where(eq(events.id, id));
  }

  /** The occurrence at that start: inserted with `status` when missing, otherwise the existing row as it is. */
  async upsertOccurrence(
    eventId: number,
    startsAt: Date,
    status: 'scheduled' | 'skipped' = 'scheduled',
  ): Promise<OccurrenceRow> {
    const [inserted] = await this.db
      .insert(eventOccurrences)
      .values({ eventId, startsAt, status })
      .onConflictDoNothing({ target: [eventOccurrences.eventId, eventOccurrences.startsAt] })
      .returning();
    if (inserted) return toOccurrence(inserted);
    const existing = await this.findOccurrence(eventId, startsAt);
    if (!existing) throw new Error(`occurrence of event ${eventId} at ${startsAt.toISOString()} vanished`);
    return existing;
  }

  async getOccurrence(id: number): Promise<OccurrenceRow | null> {
    const [row] = await this.db.select().from(eventOccurrences).where(eq(eventOccurrences.id, id));
    return row ? toOccurrence(row) : null;
  }

  async findOccurrence(eventId: number, startsAt: Date): Promise<OccurrenceRow | null> {
    const [row] = await this.db
      .select()
      .from(eventOccurrences)
      .where(and(eq(eventOccurrences.eventId, eventId), eq(eventOccurrences.startsAt, startsAt)));
    return row ? toOccurrence(row) : null;
  }

  async occurrences(eventId: number): Promise<OccurrenceRow[]> {
    const rows = await this.db
      .select()
      .from(eventOccurrences)
      .where(eq(eventOccurrences.eventId, eventId))
      .orderBy(asc(eventOccurrences.startsAt));
    return rows.map(toOccurrence);
  }

  /** Scheduled or announced occurrences that have not started yet, soonest first. */
  async upcoming(eventId: number, now: Date): Promise<OccurrenceRow[]> {
    const rows = await this.db
      .select()
      .from(eventOccurrences)
      .where(
        and(
          eq(eventOccurrences.eventId, eventId),
          inArray(eventOccurrences.status, OPEN),
          gt(eventOccurrences.startsAt, now),
        ),
      )
      .orderBy(asc(eventOccurrences.startsAt));
    return rows.map(toOccurrence);
  }

  /**
   * False when the occurrence was no longer waiting for its announcement. The answers of the announcement are saved
   * with it: an edit of the event changes the buttons of the next announcements only.
   */
  async markPosted(id: number, messageId: string, rsvpOptions: readonly string[]): Promise<boolean> {
    const rows = await this.db
      .update(eventOccurrences)
      .set({ messageId, status: 'posted', rsvpOptions: [...rsvpOptions] })
      .where(and(eq(eventOccurrences.id, id), eq(eventOccurrences.status, 'scheduled')))
      .returning({ id: eventOccurrences.id });
    return rows.length > 0;
  }

  /** False when the occurrence is already closed: the caller must delete the reminder it sent. */
  async addReminder(id: number, messageId: string): Promise<boolean> {
    const rows = await this.db
      .update(eventOccurrences)
      .set({ reminderMessageIds: sql`array_append(${eventOccurrences.reminderMessageIds}, ${messageId})` })
      .where(and(eq(eventOccurrences.id, id), inArray(eventOccurrences.status, ['scheduled', 'posted'])))
      .returning({ id: eventOccurrences.id });
    return rows.length > 0;
  }

  async closeOccurrence(id: number, status: 'done' | 'skipped'): Promise<void> {
    await this.db
      .update(eventOccurrences)
      .set({ status, reminderMessageIds: [] })
      .where(eq(eventOccurrences.id, id));
  }

  /** Removes the occurrences not announced yet (edit and pause) and returns them. */
  async deleteScheduled(eventId: number): Promise<OccurrenceRow[]> {
    const rows = await this.db
      .delete(eventOccurrences)
      .where(and(eq(eventOccurrences.eventId, eventId), eq(eventOccurrences.status, 'scheduled')))
      .returning();
    return rows.map(toOccurrence);
  }

  async saveAnswer(occurrenceId: number, identityId: IdentityId, option: string, now: Date): Promise<void> {
    await this.db
      .insert(eventRsvps)
      .values({ occurrenceId, identityId, option, updatedAt: now })
      .onConflictDoUpdate({
        target: [eventRsvps.occurrenceId, eventRsvps.identityId],
        set: { option, updatedAt: now },
      });
  }

  /** Delete my data: every answer of the person, to past and open occurrences; the occurrences they answered. */
  async deleteAnswersOf(identityId: IdentityId): Promise<number[]> {
    const rows = await this.db
      .delete(eventRsvps)
      .where(eq(eventRsvps.identityId, identityId))
      .returning({ id: eventRsvps.occurrenceId });
    return rows.map((r) => r.id).sort((a, b) => a - b);
  }

  async counts(occurrenceId: number): Promise<Map<string, number>> {
    const rows = await this.db
      .select({ option: eventRsvps.option, n: sql<number>`count(*)::int` })
      .from(eventRsvps)
      .where(eq(eventRsvps.occurrenceId, occurrenceId))
      .groupBy(eventRsvps.option);
    return new Map(rows.map((r) => [r.option, r.n]));
  }

  async answers(occurrenceId: number): Promise<Answer[]> {
    const rows = await this.db
      .select({
        identityId: eventRsvps.identityId,
        discordUserId: identities.discordUserId,
        nickname: playerAccounts.nickname,
        option: eventRsvps.option,
        updatedAt: eventRsvps.updatedAt,
      })
      .from(eventRsvps)
      .leftJoin(identities, eq(identities.id, eventRsvps.identityId))
      .leftJoin(
        playerAccounts,
        and(eq(playerAccounts.identityId, eventRsvps.identityId), eq(playerAccounts.kind, 'main')),
      )
      .where(eq(eventRsvps.occurrenceId, occurrenceId))
      .orderBy(asc(eventRsvps.updatedAt));
    return rows;
  }
}

function recurrenceColumns(r: Recurrence) {
  return {
    recurrenceKind: r.kind,
    intervalDays: r.kind === 'every_n_days' ? r.intervalDays : null,
    weekdays: r.kind === 'weekly' ? r.weekdays : null,
  };
}

function toRecurrence(row: typeof events.$inferSelect): Recurrence {
  switch (row.recurrenceKind) {
    case 'once':
      return { kind: 'once' };
    case 'every_n_days':
      return { kind: 'every_n_days', intervalDays: row.intervalDays ?? 1 };
    case 'weekly':
      return { kind: 'weekly', weekdays: row.weekdays ?? [] };
  }
}

/** A row of events as the services read it; the staff panel reads the same rows. */
export function toEvent(row: typeof events.$inferSelect): EventRow {
  return {
    id: row.id,
    allianceId: row.allianceId,
    presetKey: row.presetKey,
    name: row.name,
    emoji: row.emoji,
    recurrence: toRecurrence(row),
    anchorAt: row.anchorAt,
    durationMinutes: row.durationMinutes,
    reminderOffsetsMin: row.reminderOffsetsMin,
    postAheadHours: row.postAheadHours,
    mentionRole: row.mentionRole,
    rsvpOptions: row.rsvpOptions ?? [],
    channelId: row.channelId,
    status: row.status,
    createdBy: row.createdBy,
  };
}

export function toOccurrence(row: typeof eventOccurrences.$inferSelect): OccurrenceRow {
  return {
    id: row.id,
    eventId: row.eventId,
    startsAt: row.startsAt,
    messageId: row.messageId,
    reminderMessageIds: row.reminderMessageIds,
    status: row.status,
    rsvpOptions: row.rsvpOptions,
  };
}
