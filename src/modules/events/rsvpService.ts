import type { IdentityId } from '../../core/identity/types.ts';
import { bestEffort } from '../../core/bestEffort.ts';
import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import { canSeeAttendance, type Actor } from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import { portalStrings } from '../portal/strings.ts';
import { toCsv } from './csv.ts';
import type { EventsDeps } from './deps.ts';
import type { OccurrenceService } from './occurrenceService.ts';
import { answerOptions } from './render.ts';
import { eventsStrings as s } from './strings.ts';
import type { Attendance } from './types.ts';

export class RsvpService {
  private readonly deps: EventsDeps;
  private readonly occurrences: OccurrenceService;

  constructor(deps: EventsDeps, occurrences: OccurrenceService) {
    this.deps = deps;
    this.occurrences = occurrences;
  }

  /** Saves the answer of a user (one per occurrence, it can change) and redraws the counts. */
  async answer(
    identityId: IdentityId,
    occurrenceId: number,
    optionIndex: number,
    now = new Date(),
  ): Promise<string> {
    const found = await this.occurrences.find(occurrenceId);
    if (!found || found.occurrence.status !== 'posted') {
      throw new UserFacingError(s.eventClosed, { key: ERROR_KEYS.eventClosed });
    }
    // The buttons of the announcement as it was posted, whatever an edit changed since.
    const option = answerOptions(found.event, found.occurrence)[optionIndex];
    if (option === undefined) {
      throw new UserFacingError(coreStrings.unknownInteraction, { key: ERROR_KEYS.eventUnknownOption });
    }
    await this.deps.repo.saveAnswer(occurrenceId, identityId, option, now);
    // The answer is saved: a failed redraw is fixed by the next answer or by the closing.
    await this.occurrences
      .refresh(occurrenceId, now)
      .catch((err: unknown) => this.deps.logger.warn({ err, occurrenceId }, 'could not redraw the answers'));
    return option;
  }

  /**
   * Delete my data: all the answers of the person are deleted and the announcements still open show the new counts.
   * A failed redraw never stops the deletion.
   */
  async eraseAnswers(identityId: IdentityId): Promise<void> {
    for (const occurrenceId of await this.deps.repo.deleteAnswersOf(identityId)) {
      const occurrence = await this.deps.repo.getOccurrence(occurrenceId);
      if (occurrence?.status !== 'posted') continue;
      await bestEffort(this.deps.logger, 'event answers redraw', () =>
        this.occurrences.refresh(occurrenceId),
      );
    }
  }

  async attendance(actor: Actor, occurrenceId: number): Promise<Attendance> {
    const found = await this.occurrences.find(occurrenceId);
    if (!found) throw new UserFacingError(s.eventNotFound);
    if (!canSeeAttendance(actor, found.event.allianceId)) throw new UserFacingError(coreStrings.noPermission);
    const answers = await this.deps.repo.answers(occurrenceId);
    // Names on the server for who has Discord; a person without it (or not on the server) gets the nickname of their
    // main account, then the text the portal uses for a member without a name: never the uuid, which would reach the
    // embed on Discord (the CSV keeps it as the user_id).
    const names = new Map((await this.deps.gateway().listMembers()).map((m) => [m.id, m.displayName]));
    const order = new Map(
      answerOptions(found.event, found.occurrence).map((option, index) => [option, index]),
    );
    const rank = (option: string) => order.get(option) ?? order.size;
    const entries = answers
      .map((a) => ({
        identityId: a.identityId,
        discordUserId: a.discordUserId,
        displayName:
          (a.discordUserId === null ? undefined : names.get(a.discordUserId)) ??
          a.nickname ??
          a.discordUserId ??
          portalStrings.portalMember,
        option: a.option,
        answeredAt: a.updatedAt,
      }))
      .sort((a, b) => rank(a.option) - rank(b.option) || a.answeredAt.getTime() - b.answeredAt.getTime());
    return { ...found, entries };
  }
}

/** One row per answer, with the names as they are on the server now. */
export function attendanceCsv(a: Attendance): string {
  return toCsv([
    ['user_id', 'display_name', 'answer', 'answered_at_utc'],
    ...a.entries.map((e) => [
      e.discordUserId ?? e.identityId,
      e.displayName,
      e.option,
      e.answeredAt.toISOString(),
    ]),
  ]);
}
