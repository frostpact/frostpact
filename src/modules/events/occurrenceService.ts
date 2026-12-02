import { z } from 'zod';
import type { Scheduler } from '../../core/scheduler.ts';
import { messageLink } from '../../core/text.ts';
import { HOUR_MS } from '../structure/duration.ts';
import { occurrenceEnded } from './attendanceRules.ts';
import type { EventsDeps } from './deps.ts';
import { nextStart } from './recurrence.ts';
import { announcement, announcementView, eventTitle, reminder } from './render.ts';
import { eventsStrings as s } from './strings.ts';
import type { EventRow, OccurrenceRow } from './types.ts';

export const POST_JOB = 'events.post_occurrence';
export const REMIND_JOB = 'events.remind';
export const CLEANUP_JOB = 'events.cleanup';
const MINUTE_MS = 60_000;
/** A reminder later than this (for example after a bot outage) is dropped. */
export const REMINDER_GRACE_MS = 10 * MINUTE_MS;
/** An occurrence closes this long after its end. */
export const CLEANUP_DELAY_MS = 30 * MINUTE_MS;

const occurrencePayload = z.object({ occurrenceId: z.number().int() });
const remindPayload = z.object({ occurrenceId: z.number().int(), offset: z.number().int() });

function isOpen(o: OccurrenceRow): boolean {
  return o.status === 'scheduled' || o.status === 'posted';
}

/**
 * How an open occurrence closes when its event is deleted: Ended once it is over (the rule of attendance), even if its closing has not run yet; Cancelled before its end.
 */
function closingOnDelete(event: EventRow, occurrence: OccurrenceRow, now: Date): 'done' | 'skipped' {
  return occurrenceEnded(event, occurrence, now) ? 'done' : 'skipped';
}

/**
 * The life of an occurrence: announcement, reminders, closing. Every job checks the status of its occurrence,
 * so a job that runs again or after a change does nothing.
 */
export class OccurrenceService {
  private readonly deps: EventsDeps;

  constructor(deps: EventsDeps) {
    this.deps = deps;
  }

  /** Creates the occurrence at `startsAt` (or reuses it) and queues its announcement, reminders and closing. */
  async schedule(event: EventRow, startsAt: Date, now: Date): Promise<OccurrenceRow> {
    const occurrence = await this.deps.repo.upsertOccurrence(event.id, startsAt);
    if (isOpen(occurrence)) await this.enqueue(event, occurrence, now);
    return occurrence;
  }

  /**
   * The next open occurrence after `after`, created when missing; null when the series is over. A date already
   * closed (skipped, or done: a longer duration can make a closed one look in progress) is passed over.
   */
  async ensureNext(event: EventRow, after: Date, now: Date): Promise<OccurrenceRow | null> {
    let from = after;
    // Every turn moves `from` forward: the bound only guards against a broken schedule.
    for (let turn = 0; turn < 50; turn++) {
      const startsAt = nextStart(event, from);
      if (!startsAt) return null;
      // Only an occurrence that has already ended is lost: one in progress is still created.
      if (startsAt.getTime() + event.durationMinutes * MINUTE_MS <= now.getTime()) {
        from = new Date(now.getTime() - event.durationMinutes * MINUTE_MS);
        continue;
      }
      const existing = await this.deps.repo.findOccurrence(event.id, startsAt);
      if (existing && !isOpen(existing)) {
        from = startsAt;
        continue;
      }
      return this.schedule(event, startsAt, now);
    }
    return null;
  }

  async handlePost(payload: unknown): Promise<void> {
    const found = await this.find(occurrencePayload.parse(payload).occurrenceId);
    if (!found || found.occurrence.status !== 'scheduled') return;
    const { event, occurrence } = found;
    if (
      event.allianceId !== null &&
      (await this.deps.alliances.findById(event.allianceId))?.status !== 'active'
    ) {
      await this.deps.repo.closeOccurrence(occurrence.id, 'skipped');
      await this.deps.repo.updateEvent(event.id, { status: 'paused' });
      await this.deps.audit.notify(s.pausedArchived(eventTitle(event)));
      return;
    }
    const channelId = await this.channelOf(event);
    const counts = await this.deps.repo.counts(occurrence.id);
    const posted = { ...occurrence, status: 'posted' as const, rsvpOptions: event.rsvpOptions };
    const messageId = await this.deps
      .gateway()
      .sendMessage(channelId, announcement(announcementView(event, posted, counts)));
    if (!(await this.deps.repo.markPosted(occurrence.id, messageId, event.rsvpOptions))) {
      await this.discard(channelId, messageId);
      return;
    }
    // The bridge may have saved the announcement before this: the portal reads it again, now with its occurrence.
    await this.deps.notices.send(
      { kind: 'event.posted', occurrenceId: occurrence.id, messageId },
      this.deps.logger,
    );
  }

  async handleRemind(payload: unknown, now: Date): Promise<void> {
    const { occurrenceId, offset } = remindPayload.parse(payload);
    const found = await this.find(occurrenceId);
    if (!found || !isOpen(found.occurrence)) return;
    const { event, occurrence } = found;
    // An edit removed this reminder: its job stays in the table and does nothing.
    if (!event.reminderOffsetsMin.includes(offset)) return;
    const dueAt = occurrence.startsAt.getTime() - offset * MINUTE_MS;
    if (now.getTime() - dueAt > REMINDER_GRACE_MS) return;
    const channelId = await this.channelOf(event);
    const { allianceIds, roleIds } = await this.pinged(event);
    const link =
      occurrence.messageId === null ? null : messageLink(this.deps.guildId, channelId, occurrence.messageId);
    const messageId = await this.deps
      .gateway()
      .sendMessage(channelId, reminder(event, occurrence.startsAt, offset, roleIds, link));
    if (!(await this.deps.repo.addReminder(occurrence.id, messageId))) {
      await this.discard(channelId, messageId);
      return;
    }
    // The `event` notice: the same minute and the same people as the ping, after it went out.
    if (allianceIds.length > 0) {
      // A job that runs late (a retry, a restart) says the minutes that are really left, not the ones of its offset.
      const left = occurrence.startsAt.getTime() - now.getTime();
      await this.deps.notices.send(
        {
          kind: 'event.reminder',
          occurrenceId: occurrence.id,
          title: `${event.emoji} ${event.name}`,
          offsetMin: offset === 0 || left <= 0 ? 0 : Math.round(left / MINUTE_MS),
          allianceIds,
        },
        this.deps.logger,
      );
    }
  }

  async handleCleanup(payload: unknown, now: Date): Promise<void> {
    const found = await this.find(occurrencePayload.parse(payload).occurrenceId);
    if (!found || !isOpen(found.occurrence)) return;
    const { occurrence } = found;
    // The next occurrence first: it needs only the database, so a Discord outage cannot end the series. Under the
    // event's lock and with the event as it is now: an edit or a pause in the meantime decides it.
    const event = await this.deps.repo.withEventLock(found.event.id, async () => {
      const current = (await this.deps.repo.getEvent(found.event.id)) ?? found.event;
      if (current.status === 'active' && current.recurrence.kind !== 'once') {
        await this.ensureNext(current, occurrence.startsAt, now);
      }
      return current;
    });
    await this.close(event, occurrence, 'done');
  }

  /** Skips the next occurrence that has not started yet; null when there is none. */
  async skipNext(event: EventRow, now: Date): Promise<{ skipped: Date; next: OccurrenceRow | null } | null> {
    const [upcoming] = await this.deps.repo.upcoming(event.id, now);
    let skipped: Date;
    if (upcoming) {
      await this.close(event, upcoming, 'skipped');
      skipped = upcoming.startsAt;
    } else {
      // An occurrence is in progress and the next one is created only when it closes: mark that date skipped.
      const startsAt = event.status === 'active' ? nextStart(event, now) : null;
      if (!startsAt) return null;
      await this.deps.repo.upsertOccurrence(event.id, startsAt, 'skipped');
      skipped = startsAt;
    }
    const recurring = event.status === 'active' && event.recurrence.kind !== 'once';
    return { skipped, next: recurring ? await this.ensureNext(event, skipped, now) : null };
  }

  /**
   * An announced occurrence still open after an edit of its event: its closing moves with the
   * new duration and the new reminders still ahead are queued (one removed does not run, see handleRemind). Only the
   * database: the edit calls it under the event's lock, and redraws the announcement after (redrawEdited).
   */
  async applyEdit(event: EventRow, occurrence: OccurrenceRow, now: Date): Promise<void> {
    const start = occurrence.startsAt.getTime();
    const closeAt = Math.max(now.getTime(), start + event.durationMinutes * MINUTE_MS + CLEANUP_DELAY_MS);
    await this.deps.scheduler.reschedule(`${CLEANUP_JOB}:${occurrence.id}`, new Date(closeAt));
    await this.enqueueReminders(event, occurrence, now);
  }

  /**
   * The announcement of an edited occurrence drawn again with the new name, emoji and duration, keeping the answer
   * buttons it was posted with. The edit is saved: a failed redraw is fixed by the next answer or by the closing.
   */
  async redrawEdited(occurrenceId: number): Promise<void> {
    await this.refresh(occurrenceId).catch((err: unknown) =>
      this.deps.logger.warn({ err, occurrenceId }, 'could not redraw an edited announcement'),
    );
  }

  /**
   * The occurrences not announced yet removed (an edit, a pause): they go, and their jobs (announcement, reminders,
   * closing) with them, so none is left behind to run on nothing. The reminders are those of the event as it was.
   */
  async removeScheduled(event: EventRow): Promise<OccurrenceRow[]> {
    const removed = await this.deps.repo.deleteScheduled(event.id);
    await this.deps.scheduler.cancel(
      removed.flatMap((o) => [
        `${POST_JOB}:${o.id}`,
        `${CLEANUP_JOB}:${o.id}`,
        ...event.reminderOffsetsMin.map((offset) => `${REMIND_JOB}:${o.id}:${offset}`),
      ]),
    );
    return removed;
  }

  /** Cancels one occurrence: its announcement becomes Cancelled and its reminders are deleted. */
  async cancel(event: EventRow, occurrence: OccurrenceRow): Promise<void> {
    await this.close(event, occurrence, 'skipped');
  }

  /** Redraws the announcement with the current answers. */
  async refresh(occurrenceId: number, now = new Date()): Promise<void> {
    const found = await this.find(occurrenceId);
    if (!found || found.occurrence.messageId === null) return;
    const { event, occurrence } = found;
    const gw = this.deps.gateway();
    const counts = await this.deps.repo.counts(occurrenceId);
    await gw.editMessage(
      event.channelId,
      occurrence.messageId ?? '',
      announcement(announcementView(event, occurrence, counts)),
    );
    // A close that ran while the message was being edited has written Ended or Cancelled: the last edit
    // must not win with the open view, so the closed state is drawn again.
    const current = await this.deps.repo.getOccurrence(occurrenceId);
    if (current === null) {
      // The event was deleted meanwhile: its announcement is closed as the deletion closed it, never open again.
      const status = closingOnDelete(event, occurrence, now);
      const view = announcementView(event, { ...occurrence, status }, counts);
      await gw.editMessage(
        event.channelId,
        occurrence.messageId ?? '',
        announcement({ ...view, occurrenceId: null }),
      );
    } else if (!isOpen(current) && current.messageId !== null) {
      await gw.editMessage(
        event.channelId,
        current.messageId,
        announcement(announcementView(event, current, await this.deps.repo.counts(occurrenceId))),
      );
    }
  }

  /**
   * Before an event is deleted: its open announcements lose their reminders and become Cancelled, or Ended when the
   * occurrence is already over and only its closing was left.
   */
  async cancelOpen(event: EventRow, now = new Date()): Promise<void> {
    for (const occurrence of await this.deps.repo.occurrences(event.id)) {
      if (!isOpen(occurrence)) continue;
      await this.close(event, occurrence, closingOnDelete(event, occurrence, now), false).catch(
        (err: unknown) =>
          this.deps.logger.warn({ err, occurrenceId: occurrence.id }, 'could not cancel an occurrence'),
      );
    }
  }

  async find(occurrenceId: number): Promise<{ event: EventRow; occurrence: OccurrenceRow } | null> {
    const occurrence = await this.deps.repo.getOccurrence(occurrenceId);
    const event = occurrence ? await this.deps.repo.getEvent(occurrence.eventId) : null;
    return occurrence && event ? { event, occurrence } : null;
  }

  /**
   * Deletes the reminders, turns the announcement into Ended or Cancelled, and closes the occurrence. `buttons` false:
   * the event is being deleted, so its announcement keeps no button (nothing left to answer or to open).
   */
  private async close(
    event: EventRow,
    occurrence: OccurrenceRow,
    status: 'done' | 'skipped',
    buttons = true,
  ): Promise<void> {
    const gw = this.deps.gateway();
    for (const id of occurrence.reminderMessageIds) {
      await gw
        .deleteMessage(event.channelId, id)
        .catch((err: unknown) =>
          this.deps.logger.warn({ err, messageId: id }, 'could not delete a reminder'),
        );
    }
    if (occurrence.messageId !== null) {
      const counts = await this.deps.repo.counts(occurrence.id);
      const view = announcementView(event, { ...occurrence, status }, counts);
      // A failure here makes the job try again: the steps before it do nothing the second time.
      await gw.editMessage(
        event.channelId,
        occurrence.messageId,
        announcement(buttons ? view : { ...view, occurrenceId: null }),
      );
    }
    await this.deps.repo.closeOccurrence(occurrence.id, status);
  }

  /** The occurrence changed while the message was being sent: the message must not stay in the channel. */
  private async discard(channelId: string, messageId: string): Promise<void> {
    await this.deps
      .gateway()
      .deleteMessage(channelId, messageId)
      .catch((err: unknown) =>
        this.deps.logger.warn({ err, messageId }, 'could not delete an orphan message'),
      );
  }

  /** The events channel of the template: /setup apply may have recreated it since the event was made. */
  private async channelOf(event: EventRow): Promise<string> {
    const current = await this.deps.setup.channelId('events', event.allianceId);
    if (current === null || current === event.channelId) return event.channelId;
    await this.deps.repo.updateEvent(event.id, { channelId: current });
    return current;
  }

  /**
   * Who a reminder pings: the member role of the event's alliance, or of every active one for a state event;
   * an alliance whose role is missing is not pinged, on Discord nor in the portal.
   */
  private async pinged(event: EventRow): Promise<{ allianceIds: number[]; roleIds: string[] }> {
    if (!event.mentionRole) return { allianceIds: [], roleIds: [] };
    const allianceIds =
      event.allianceId === null
        ? (await this.deps.alliances.listActive()).map((a) => a.id)
        : [event.allianceId];
    const roles = await Promise.all(allianceIds.map((id) => this.deps.setup.roleId('member', id)));
    return {
      allianceIds: allianceIds.filter((_, i) => roles[i] !== null),
      roleIds: roles.filter((id): id is string => id !== null),
    };
  }

  private async enqueue(event: EventRow, occurrence: OccurrenceRow, now: Date): Promise<void> {
    const { scheduler } = this.deps;
    const start = occurrence.startsAt.getTime();
    const payload = { occurrenceId: occurrence.id };
    const postAt = Math.max(now.getTime(), start - event.postAheadHours * HOUR_MS);
    await scheduler.enqueue(POST_JOB, new Date(postAt), payload, {
      dedupeKey: `${POST_JOB}:${occurrence.id}`,
    });
    await this.enqueueReminders(event, occurrence, now);
    const closeAt = start + event.durationMinutes * MINUTE_MS + CLEANUP_DELAY_MS;
    await scheduler.enqueue(CLEANUP_JOB, new Date(closeAt), payload, {
      dedupeKey: `${CLEANUP_JOB}:${occurrence.id}`,
    });
  }

  /** The reminders still ahead; one already waiting keeps its job (the dedupe key). */
  private async enqueueReminders(event: EventRow, occurrence: OccurrenceRow, now: Date): Promise<void> {
    const start = occurrence.startsAt.getTime();
    for (const offset of event.reminderOffsetsMin) {
      const at = start - offset * MINUTE_MS;
      if (at < now.getTime()) continue;
      await this.deps.scheduler.enqueue(
        REMIND_JOB,
        new Date(at),
        { occurrenceId: occurrence.id, offset },
        { dedupeKey: `${REMIND_JOB}:${occurrence.id}:${offset}` },
      );
    }
  }
}

export function registerOccurrenceJobs(scheduler: Scheduler, service: OccurrenceService): void {
  scheduler.register(POST_JOB, (payload) => service.handlePost(payload));
  scheduler.register(REMIND_JOB, (payload, job) => service.handleRemind(payload, job.now));
  scheduler.register(CLEANUP_JOB, (payload, job) => service.handleCleanup(payload, job.now));
}
