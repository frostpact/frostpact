import type { IdentityId } from '../../core/identity/types.ts';
import { mention } from '../../core/identity/types.ts';
import { UserFacingError } from '../../core/errors.ts';
import { canManageEvents, type Actor } from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import type { AttendanceRepo, Attendee, MarkRow } from './attendanceRepo.ts';
import { occurrenceEnded, optionState, wasMemberAt } from './attendanceRules.ts';
import type { EventsDeps } from './deps.ts';
import { eventTarget } from './eventService.ts';
import { answerOptions } from './render.ts';
import { eventsStrings as s } from './strings.ts';
import type { EventRow, OccurrenceRow } from './types.ts';

/**
 * Attendance marked by the staff: who showed up at an ended occurrence, one member at a time
 * or from the answers. The answers (event_rsvps) never change; the marks are their own rows.
 *
 * Attendance follows the member's current alliance: a member moved to another alliance since leaves the people of
 * the old alliance's occurrences (they cannot be marked there any more), and a mark already saved for them stays;
 * Mark from answers keeps it, as it keeps the mark of a member who left and came back after the occurrence.
 */
export class AttendanceService {
  private readonly deps: EventsDeps;
  private readonly repo: AttendanceRepo;

  constructor(deps: EventsDeps, repo: AttendanceRepo) {
    this.deps = deps;
    this.repo = repo;
  }

  /** One member present or absent; a mark written again replaces the first. The log row stays out of #bot-log. */
  async mark(
    actor: Actor,
    occurrenceId: number,
    memberId: IdentityId,
    present: boolean,
    now = new Date(),
  ): Promise<MarkRow> {
    const { event, occurrence } = await this.markable(actor, occurrenceId, now);
    const member = await this.repo.member(memberId);
    if (!member || !belongs(member, event, occurrence)) throw new UserFacingError(s.markNotMember);
    const mark: MarkRow = {
      occurrenceId,
      identityId: memberId,
      present,
      markedBy: actor.identityId,
      markedAt: now,
    };
    await this.repo.save(mark);
    await this.deps.audit.record(
      {
        actorId: actor.identityId,
        action: 'event.attendance',
        target: mention({ id: member.identityId, discordUserId: member.discordUserId }),
        details: { event: eventTarget(event), occurrence: occurrence.startsAt.toISOString(), present },
        allianceId: event.allianceId,
      },
      { notify: false },
    );
    return mark;
  }

  /**
   * Every member of the occurrence marked from the answers: present who answered going (not No, Not, Unavailable
   * nor Maybe), absent everyone else, in one transaction. The marks of who is no longer one of them (moved to another
   * alliance, or approved again after the occurrence) are kept: `kept` counts them.
   */
  async markFromAnswers(
    actor: Actor,
    occurrenceId: number,
    now = new Date(),
  ): Promise<{ present: number; marked: number; kept: number }> {
    const { event, occurrence } = await this.markable(actor, occurrenceId, now);
    if (answerOptions(event, occurrence).length === 0) throw new UserFacingError(s.markNoButtons);
    const people = await this.repo.people(event.allianceId, occurrence.id);
    const marks: MarkRow[] = people
      .filter((m) => wasMemberAt(m, occurrence.startsAt))
      .map((m) => ({
        occurrenceId,
        identityId: m.identityId,
        present: m.option !== null && optionState(m.option) === 'going',
        markedBy: actor.identityId,
        markedAt: now,
      }));
    const kept = await this.repo.replace(occurrence.id, marks);
    const present = marks.filter((m) => m.present).length;
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'event.attendance',
      target: eventTarget(event),
      details: {
        occurrence: occurrence.startsAt.toISOString(),
        present,
        marked: marks.length,
        ...(kept > 0 && { kept }),
        from: 'answers',
      },
      allianceId: event.allianceId,
    });
    return { present, marked: marks.length, kept };
  }

  /** An occurrence the actor may mark now: its event's managers, after its end, not cancelled. */
  private async markable(
    actor: Actor,
    occurrenceId: number,
    now: Date,
  ): Promise<{ event: EventRow; occurrence: OccurrenceRow }> {
    const occurrence = await this.deps.repo.getOccurrence(occurrenceId);
    const event = occurrence ? await this.deps.repo.getEvent(occurrence.eventId) : null;
    if (!occurrence || !event) throw new UserFacingError(s.occurrenceNotFound);
    if (!canManageEvents(actor, event.allianceId)) throw new UserFacingError(coreStrings.noPermission);
    if (occurrence.status === 'skipped') throw new UserFacingError(s.markCancelled);
    if (!occurrenceEnded(event, occurrence, now)) throw new UserFacingError(s.markNotEnded);
    return { event, occurrence };
  }
}

/** A member of the event's alliance (any alliance for a state event) who was a member when it started. */
function belongs(member: Attendee, event: EventRow, occurrence: OccurrenceRow): boolean {
  if (event.allianceId !== null && member.allianceId !== event.allianceId) return false;
  return wasMemberAt(member, occurrence.startsAt);
}
