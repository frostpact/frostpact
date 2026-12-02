import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import { asIdentityId, type IdentityId } from '../../core/identity/types.ts';
import type { Actor } from '../../core/permissions.ts';
import { plain } from '../../core/text.ts';
import { bestEffort, bestEffortValue } from '../members/bestEffort.ts';
import { structureStrings } from '../structure/strings.ts';
import { transcriptChannelKey } from './access.ts';
import type { TicketsDeps } from './deps.ts';
import { applicationFlags, ticketName } from './render.ts';
import { ticketsStrings as s } from './strings.ts';
import type { TicketService } from './ticketService.ts';
import {
  closeLog,
  renderTranscript,
  TRANSCRIPT_MAX,
  type Person,
  type TranscriptHeader,
} from './transcript.ts';
import { REASON_MAX } from './ui.ts';

/** Close: transcript in #ticket-logs (#bot-log for reports), DM to the author, channel deleted. */
export class CloseService {
  private readonly deps: TicketsDeps;
  private readonly tickets: TicketService;

  constructor(deps: TicketsDeps, tickets: TicketService) {
    this.deps = deps;
    this.tickets = tickets;
  }

  /**
   * One Close at a time: the first one moves the ticket to closing, a second click finds it so and stops.
   * If the transcript, or then the close itself, cannot be saved the ticket is open again and its channel stays; a
   * transcript already posted is deleted once the ticket reads as not closed, so a ticket keeps one. A close that the
   * database saved before its error goes on as any other.
   */
  async close(
    actor: Actor,
    ticketId: number,
    reasonInput: string,
    now = new Date(),
  ): Promise<{ channelDeleted: boolean }> {
    const reason = reasonInput.trim();
    if (reason.length < 1 || reason.length > REASON_MAX)
      throw new UserFacingError(s.invalidReason, { key: ERROR_KEYS.ticketReason });
    const ticket = await this.tickets.closable(actor, ticketId);
    const logKey = transcriptChannelKey(ticket);
    const logChannelId = await this.deps.setup.channelId(logKey, null);
    if (!logChannelId) throw new UserFacingError(structureStrings.runSetupFirst);
    const closedBy = await this.person(actor.identityId);
    const closing = await this.deps.repo.beginClose(ticket.id);
    if (!closing) throw new UserFacingError(s.closeInProgress, { key: ERROR_KEYS.ticketClosing });

    const gw = this.deps.gateway();
    const name = ticketName(closing);
    let transcriptMessageId: string;
    try {
      const alliance =
        closing.allianceId === null ? null : await this.deps.alliances.findById(closing.allianceId);
      const header: TranscriptHeader = {
        name,
        type: closing.type,
        author: await this.person(closing.authorId),
        allianceTag: alliance?.tag ?? null,
        openedAt: closing.createdAt,
        claimedBy: closing.claimedBy === null ? null : await this.person(closing.claimedBy),
        closedBy,
        closedAt: now,
        reason,
        form: closing.form,
        flags: closing.form.type === 'application' ? applicationFlags(closing.form, alliance) : [],
        cardMessageId: closing.cardMessageId,
        reported:
          closing.form.type === 'report' && closing.form.reportedIdentityId
            ? (await this.person(asIdentityId(closing.form.reportedIdentityId))).name
            : null,
      };
      const fetched = await gw.fetchMessages(closing.channelId, TRANSCRIPT_MAX);
      transcriptMessageId = await gw.sendMessage(
        logChannelId,
        closeLog(header, renderTranscript(header, fetched)),
      );
    } catch (err) {
      this.deps.logger.warn({ err, ticketId: closing.id }, 'could not save a ticket transcript');
      await this.deps.repo.abortClose(closing.id);
      throw new UserFacingError(s.transcriptFailed, { key: ERROR_KEYS.ticketTranscriptFailed });
    }
    const { logger } = this.deps;
    let closed: boolean;
    try {
      closed = await this.deps.repo.finishClose(closing.id, {
        closedBy: actor.identityId,
        reason,
        closedAt: now,
        transcriptMessageId,
      });
    } catch (err) {
      logger.error({ err, ticketId: closing.id }, 'could not save a ticket close');
      // The error can come after the database saved the close: the ticket as it is now tells.
      const saved = await bestEffortValue(logger, 'ticket close check', () => this.deps.repo.get(closing.id));
      if (saved?.status !== 'closed') {
        // Not closed: the ticket is open again and its channel stays. One transcript per ticket: the next Close
        // posts a new one, so this one goes. When the ticket cannot be read the close may be saved, and it stays.
        if (saved !== undefined) {
          await bestEffort(logger, 'ticket transcript removal', () =>
            gw.deleteMessage(logChannelId, transcriptMessageId),
          );
        }
        await bestEffort(logger, 'ticket reopen', () => this.deps.repo.abortClose(closing.id));
        throw new UserFacingError(s.closeFailed, { key: ERROR_KEYS.ticketCloseFailed });
      }
      closed = saved.transcriptMessageId === transcriptMessageId;
    }
    // Closed meanwhile by someone else (a ticket without its channel): no DM, the channel is not touched.
    if (!closed) throw new UserFacingError(s.ticketClosed, { key: ERROR_KEYS.ticketClosed });

    const author = await bestEffortValue(logger, 'ticket author', () =>
      this.deps.identities.person(closing.authorId),
    );
    // DMs closed: sendDm answers false and the close goes on.
    await bestEffort(logger, 'ticket close DM', async () => {
      // An author without Discord has no DMs to receive: the portal tells them.
      if (author?.discordUserId == null) return;
      await gw.sendDm(author.discordUserId, {
        content: s.dmClosed(name, plain(closedBy.name), plain(reason)),
        allowedMentions: { parse: [] },
      });
    });
    const channelDeleted = await bestEffort(logger, 'ticket channel deletion', () =>
      gw.deleteChannel(closing.channelId),
    );
    await bestEffort(logger, 'ticket close audit', () =>
      this.deps.audit.record({
        actorId: actor.identityId,
        action: 'ticket.close',
        target: name,
        details: { reason },
        allianceId: closing.allianceId,
      }),
    );
    await bestEffort(logger, 'ticket participants', () => this.deps.participants.clear(closing.id));
    // The portal unlinks the channel and, for an author without Discord, writes the notification.
    await this.deps.notices.send(
      {
        kind: 'ticket.closed',
        ticketId: closing.id,
        channelId: closing.channelId,
        authorId: closing.authorId,
        authorHasDiscord: author?.discordUserId != null,
        by: await this.tickets.displayName(actor.identityId),
        reason,
      },
      logger,
    );
    return { channelDeleted };
  }

  /**
   * A person for the transcript: the bot when there is no id (closed by itself); otherwise the server name, else
   * the nickname of the main account, else for a person without Discord "Portal member" (never their uuid),
   * else the snowflake.
   */
  async person(id: IdentityId | null): Promise<Person> {
    if (id === null) return { id: 'system', name: 'the bot' };
    const known = await this.deps.identities.person(id);
    const shown = known?.discordUserId ?? id;
    // A person without Discord is not in the server: nothing to ask the gateway.
    const inServer =
      known?.discordUserId == null ? null : await this.deps.gateway().getMember(known.discordUserId);
    if (inServer) return { id: shown, name: inServer.displayName };
    const nickname = (await this.deps.members.mainAccount(id))?.nickname;
    const name = nickname ?? (known?.discordUserId == null ? await this.deps.identities.nickname(id) : shown);
    return { id: shown, name };
  }
}
