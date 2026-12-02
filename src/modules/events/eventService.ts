import { UserFacingError } from '../../core/errors.ts';
import { canManageEvents, type Actor } from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import { structureStrings } from '../structure/strings.ts';
import type { EventsDeps } from './deps.ts';
import type { EventPatch } from './eventRepo.ts';
import type { OccurrenceService } from './occurrenceService.ts';
import { checkFields } from './presets.ts';
import { checkSchedule, formatRecurrence } from './recurrence.ts';
import { eventTitle } from './render.ts';
import { eventsStrings as s } from './strings.ts';
import type {
  EventFields,
  EventRow,
  EventSummary,
  EventUpdate,
  NewEvent,
  OccurrenceRow,
  Recurrence,
} from './types.ts';

const MINUTE_MS = 60_000;

export interface ScheduleChange {
  startsAt: Date;
  recurrence: Recurrence;
  mentionRole: boolean;
}

/** How an event appears in #bot-log. */
export function eventTarget(event: EventRow): string {
  return `${eventTitle(event)} (#${event.id})`;
}
const target = eventTarget;

/** The fields of an event as they are: an edit that changes only some of them starts from here. */
export function fieldsOf(event: EventRow): EventFields {
  return {
    name: event.name,
    emoji: event.emoji,
    durationMinutes: event.durationMinutes,
    reminderOffsetsMin: event.reminderOffsetsMin,
    postAheadHours: event.postAheadHours,
    mentionRole: event.mentionRole,
    rsvpOptions: event.rsvpOptions,
  };
}

/** The fields an edit changed, in the words of #bot-log: "name,duration,answers". */
function changedFields(before: EventRow, after: EventRow, schedule: boolean): string {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const changed = [
    before.name !== after.name && 'name',
    before.emoji !== after.emoji && 'emoji',
    before.durationMinutes !== after.durationMinutes && 'duration',
    !same(before.reminderOffsetsMin, after.reminderOffsetsMin) && 'reminders',
    before.postAheadHours !== after.postAheadHours && 'post_ahead',
    !same(before.rsvpOptions, after.rsvpOptions) && 'answers',
    before.mentionRole !== after.mentionRole && 'mention',
    schedule && 'schedule',
  ].filter((x): x is string => x !== false);
  return changed.length > 0 ? changed.join(',') : 'nothing';
}

export class EventService {
  private readonly deps: EventsDeps;
  private readonly occurrences: OccurrenceService;

  constructor(deps: EventsDeps, occurrences: OccurrenceService) {
    this.deps = deps;
    this.occurrences = occurrences;
  }

  async create(
    actor: Actor,
    input: NewEvent,
    now = new Date(),
  ): Promise<{ event: EventRow; first: OccurrenceRow }> {
    if (!canManageEvents(actor, input.allianceId)) throw new UserFacingError(coreStrings.noPermission);
    await this.requireActiveAlliance(input.allianceId);
    // The rules of the catalog for every way in: the wizard and the panel.
    const fields = checkFields(input);
    const recurrence = checkSchedule(input.startsAt, input.recurrence, now);
    const channelId = await this.deps.setup.channelId('events', input.allianceId);
    if (!channelId) throw new UserFacingError(structureStrings.runSetupFirst);
    const event = await this.deps.repo.insertEvent({
      ...input,
      ...fields,
      recurrence,
      channelId,
      createdBy: actor.identityId,
    });
    const first = await this.occurrences.schedule(event, input.startsAt, now);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'event.create',
      target: target(event),
      details: { first: input.startsAt.toISOString(), repeats: formatRecurrence(input.recurrence) },
      allianceId: event.allianceId,
    });
    return { event, first };
  }

  async summary(actor: Actor, eventId: number, now = new Date()): Promise<EventSummary> {
    return this.summarize(await this.manageable(actor, eventId), now);
  }

  /** 'all' (Admins), the events of one alliance (its staff), or null for the state events (Admins). */
  async list(actor: Actor, scope: number | null | 'all', now = new Date()): Promise<EventSummary[]> {
    const allowed = scope === 'all' ? actor.isAdmin : canManageEvents(actor, scope);
    if (!allowed) throw new UserFacingError(coreStrings.noPermission);
    const summaries: EventSummary[] = [];
    for (const event of await this.deps.repo.listEvents(scope))
      summaries.push(await this.summarize(event, now));
    return summaries;
  }

  /** Edit schedule on Discord: the full edit below, with every other field as it is. */
  async updateSchedule(
    actor: Actor,
    eventId: number,
    change: ScheduleChange,
    now = new Date(),
  ): Promise<{ summary: EventSummary; announced: OccurrenceRow | null }> {
    const event = await this.manageable(actor, eventId);
    const { startsAt, recurrence, mentionRole } = change;
    return this.update(
      actor,
      eventId,
      { ...fieldsOf(event), mentionRole, schedule: { startsAt, recurrence } },
      now,
    );
  }

  /**
   * The full edit of an event, the one path of the panel and of Edit schedule. The fields
   * follow the rules of the catalog, the schedule (when given) those of the form. The occurrences not announced yet
   * are made again with the new values; one announced and still open is drawn again at once and keeps the answer
   * buttons it was posted with. With a new schedule an announcement at another date stays and is returned, so the
   * staff can cancel it. The changes to the occurrences run under the event's lock, with the event read again there:
   * a closing, a pause or another edit at the same time waits.
   */
  async update(
    actor: Actor,
    eventId: number,
    input: EventUpdate,
    now = new Date(),
  ): Promise<{ summary: EventSummary; announced: OccurrenceRow | null }> {
    const checked = await this.manageable(actor, eventId);
    const fields = checkFields(input);
    const schedule = input.schedule && {
      startsAt: input.schedule.startsAt,
      recurrence: checkSchedule(input.schedule.startsAt, input.schedule.recurrence, now),
    };
    const { event, updated, open, announced } = await this.deps.repo.withEventLock(checked.id, async () => {
      const event = await this.mustGet(checked.id);
      const removed = await this.occurrences.removeScheduled(event);
      const updated = await this.mustUpdate(event.id, {
        ...fields,
        ...(schedule && { recurrence: schedule.recurrence, anchorAt: schedule.startsAt }),
      });
      const open = (await this.deps.repo.occurrences(event.id)).filter((o) => o.status === 'posted');
      for (const occurrence of open) await this.occurrences.applyEdit(updated, occurrence, now);
      if (updated.status === 'active') {
        if (schedule)
          await this.occurrences.ensureNext(updated, new Date(schedule.startsAt.getTime() - 1), now);
        // The occurrence removed is made again with the new values, at its date and never earlier: one the closing
        // job has just made beside an open announcement comes back, and no second one is opened beside it.
        else if (removed.length > 0) {
          const first = Math.min(...removed.map((o) => o.startsAt.getTime()));
          await this.occurrences.ensureNext(updated, new Date(first - 1), now);
        }
        // Nothing was waiting: without an open announcement the next occurrence is made at once (one in progress is
        // kept); with one, the next is made when it closes, as always.
        else if (open.length === 0) {
          await this.occurrences.ensureNext(
            updated,
            new Date(now.getTime() - updated.durationMinutes * MINUTE_MS),
            now,
          );
        }
      }
      const announced = schedule
        ? ((await this.deps.repo.upcoming(event.id, now)).find(
            (o) => o.status === 'posted' && o.startsAt.getTime() !== schedule.startsAt.getTime(),
          ) ?? null)
        : null;
      return { event, updated, open, announced };
    });
    // Discord after the lock: the announcements still open drawn again with the new values.
    for (const occurrence of open) await this.occurrences.redrawEdited(occurrence.id);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'event.edit',
      target: target(updated),
      details: {
        changed: changedFields(event, updated, schedule !== null),
        ...(schedule && {
          first: schedule.startsAt.toISOString(),
          repeats: formatRecurrence(schedule.recurrence),
        }),
        mention: updated.mentionRole,
      },
      allianceId: updated.allianceId,
    });
    return { summary: await this.summarize(updated, now), announced };
  }

  async pause(actor: Actor, eventId: number): Promise<EventRow> {
    const checked = await this.manageable(actor, eventId);
    // Under the event's lock: a closing that is making the next occurrence ends first, then it goes too.
    const updated = await this.deps.repo.withEventLock(checked.id, async () => {
      const event = await this.mustGet(checked.id);
      if (event.status === 'paused') throw new UserFacingError(s.alreadyPaused);
      await this.occurrences.removeScheduled(event);
      return this.mustUpdate(event.id, { status: 'paused' });
    });
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'event.pause',
      target: target(updated),
      allianceId: updated.allianceId,
    });
    return updated;
  }

  async resume(
    actor: Actor,
    eventId: number,
    now = new Date(),
  ): Promise<{ event: EventRow; next: OccurrenceRow | null }> {
    const event = await this.manageable(actor, eventId);
    if (event.status === 'active') throw new UserFacingError(s.notPaused);
    await this.requireActiveAlliance(event.allianceId);
    const updated = await this.mustUpdate(event.id, { status: 'active' });
    const next = await this.occurrences.ensureNext(updated, now, now);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'event.resume',
      target: target(updated),
      allianceId: updated.allianceId,
    });
    return { event: updated, next };
  }

  async skipNext(
    actor: Actor,
    eventId: number,
    now = new Date(),
  ): Promise<{ event: EventRow; skipped: Date; next: OccurrenceRow | null }> {
    const event = await this.manageable(actor, eventId);
    const result = await this.occurrences.skipNext(event, now);
    if (!result) throw new UserFacingError(s.noUpcoming);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'event.skip',
      target: target(event),
      details: { skipped: result.skipped.toISOString() },
      allianceId: event.allianceId,
    });
    return { event, ...result };
  }

  /** Cancels one given occurrence (the one a button showed), not whichever is next now. */
  async cancelOccurrence(
    actor: Actor,
    eventId: number,
    occurrenceId: number,
    now = new Date(),
  ): Promise<{ event: EventRow; skipped: Date; next: OccurrenceRow | null }> {
    const event = await this.manageable(actor, eventId);
    const occurrence = await this.deps.repo.getOccurrence(occurrenceId);
    const open = occurrence?.status === 'scheduled' || occurrence?.status === 'posted';
    if (
      !occurrence ||
      occurrence.eventId !== event.id ||
      !open ||
      occurrence.startsAt.getTime() <= now.getTime()
    ) {
      throw new UserFacingError(s.occurrenceGone);
    }
    await this.occurrences.cancel(event, occurrence);
    const recurring = event.status === 'active' && event.recurrence.kind !== 'once';
    if (recurring) await this.occurrences.ensureNext(event, occurrence.startsAt, now);
    // The real next one: after an Edit an earlier occurrence may still be waiting.
    const next = (await this.deps.repo.upcoming(event.id, now))[0] ?? null;
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'event.skip',
      target: target(event),
      details: { skipped: occurrence.startsAt.toISOString() },
      allianceId: event.allianceId,
    });
    return { event, skipped: occurrence.startsAt, next };
  }

  async remove(actor: Actor, eventId: number, now = new Date()): Promise<EventRow> {
    const event = await this.manageable(actor, eventId);
    await this.occurrences.cancelOpen(event, now);
    await this.deps.repo.deleteEvent(event.id);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'event.delete',
      target: target(event),
      allianceId: event.allianceId,
    });
    return event;
  }

  private async manageable(actor: Actor, eventId: number): Promise<EventRow> {
    const event = await this.deps.repo.getEvent(eventId);
    if (!event) throw new UserFacingError(s.eventNotFound);
    if (!canManageEvents(actor, event.allianceId)) throw new UserFacingError(coreStrings.noPermission);
    return event;
  }

  private async requireActiveAlliance(allianceId: number | null): Promise<void> {
    if (allianceId === null) return;
    const alliance = await this.deps.alliances.findById(allianceId);
    if (alliance?.status !== 'active') throw new UserFacingError(s.allianceInactive);
  }

  private async mustGet(id: number): Promise<EventRow> {
    const event = await this.deps.repo.getEvent(id);
    if (!event) throw new UserFacingError(s.eventNotFound);
    return event;
  }

  private async mustUpdate(id: number, patch: EventPatch): Promise<EventRow> {
    const updated = await this.deps.repo.updateEvent(id, patch);
    if (!updated) throw new UserFacingError(s.eventNotFound);
    return updated;
  }

  private async summarize(event: EventRow, now: Date): Promise<EventSummary> {
    const [next] = await this.deps.repo.upcoming(event.id, now);
    const alliance = event.allianceId === null ? null : await this.deps.alliances.findById(event.allianceId);
    return { event, next: next ?? null, allianceTag: alliance?.tag ?? null };
  }
}
