import { and, eq, inArray, isNotNull, or } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { eventAttendance, eventRsvps, identities, members } from '../../core/db/schema.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { MemberStatus } from '../members/types.ts';

/** A mark of the staff: present or absent at an ended occurrence. */
export interface MarkRow {
  occurrenceId: number;
  identityId: IdentityId;
  present: boolean;
  markedBy: IdentityId;
  markedAt: Date;
}

/** A registered member as attendance needs them. */
export interface Attendee {
  identityId: IdentityId;
  discordUserId: string | null;
  allianceId: number;
  status: MemberStatus;
  approvedAt: Date | null;
}

/** The marks of event_attendance and the members they are about. */
export class AttendanceRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async member(identityId: IdentityId): Promise<Attendee | null> {
    const [row] = await this.db
      .select({
        identityId: members.identityId,
        discordUserId: identities.discordUserId,
        allianceId: members.allianceId,
        status: members.status,
        approvedAt: members.approvedAt,
      })
      .from(members)
      .leftJoin(identities, eq(identities.id, members.identityId))
      .where(eq(members.identityId, identityId));
    return row ?? null;
  }

  /**
   * The people Mark from answers marks, with their answer: the approved members of the alliance (of every alliance for
   * a state event, `allianceId` null) and the members gone since who answered it or were marked. Attendance follows
   * the member's current alliance: a member moved to another alliance since is not one of
   * them, and the mark the staff saved for them stays as it is.
   */
  async people(
    allianceId: number | null,
    occurrenceId: number,
  ): Promise<(Attendee & { option: string | null })[]> {
    const ofAlliance = allianceId === null ? undefined : eq(members.allianceId, allianceId);
    const marked = isNotNull(eventAttendance.identityId);
    return this.db
      .select({
        identityId: members.identityId,
        discordUserId: identities.discordUserId,
        allianceId: members.allianceId,
        status: members.status,
        approvedAt: members.approvedAt,
        option: eventRsvps.option,
      })
      .from(members)
      .leftJoin(identities, eq(identities.id, members.identityId))
      .leftJoin(
        eventRsvps,
        and(eq(eventRsvps.identityId, members.identityId), eq(eventRsvps.occurrenceId, occurrenceId)),
      )
      .leftJoin(
        eventAttendance,
        and(
          eq(eventAttendance.identityId, members.identityId),
          eq(eventAttendance.occurrenceId, occurrenceId),
        ),
      )
      .where(
        or(
          and(ofAlliance, eq(members.status, 'approved')),
          and(ofAlliance, eq(members.status, 'left'), or(isNotNull(eventRsvps.option), marked)),
        ),
      );
  }

  async save(mark: MarkRow): Promise<void> {
    await this.db
      .insert(eventAttendance)
      .values({ ...toColumns(mark) })
      .onConflictDoUpdate({
        target: [eventAttendance.occurrenceId, eventAttendance.identityId],
        set: { present: mark.present, markedBy: mark.markedBy, markedAt: mark.markedAt },
      });
  }

  /**
   * The marks of these members at an occurrence replaced, in one transaction; the marks of anyone else (a member who
   * came back or moved since) stay as they are. Returns how many of those were kept.
   */
  async replace(occurrenceId: number, marks: readonly MarkRow[]): Promise<number> {
    return this.db.transaction(async (tx) => {
      const ids = marks.map((m) => m.identityId);
      const ofOccurrence = eq(eventAttendance.occurrenceId, occurrenceId);
      if (ids.length > 0) {
        await tx.delete(eventAttendance).where(and(ofOccurrence, inArray(eventAttendance.identityId, ids)));
        await tx.insert(eventAttendance).values(marks.map(toColumns));
      }
      return (
        (await tx.select({ id: eventAttendance.identityId }).from(eventAttendance).where(ofOccurrence))
          .length - marks.length
      );
    });
  }

  /** The marks of the occurrences (primary key occurrence_id, identity_id). */
  async marks(occurrenceIds: readonly number[]): Promise<MarkRow[]> {
    if (occurrenceIds.length === 0) return [];
    const rows = await this.db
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
}

function toColumns(m: MarkRow) {
  return {
    occurrenceId: m.occurrenceId,
    identityId: m.identityId,
    present: m.present,
    markedBy: m.markedBy,
    markedAt: m.markedAt,
  };
}
