import type { IdentityId } from './identity/types.ts';
import type { Logger } from './logger.ts';
import type { Rank } from './permissions.ts';

/**
 * A fact a module tells the people of the portal: no text, only data. The
 * members and events modules, the silence and the link of Discord send them; the portal module listens.
 */
export type Notice =
  | { kind: 'request.approved'; identityId: IdentityId; allianceTag: string; rank: Rank }
  | { kind: 'request.rejected'; identityId: IdentityId; allianceTag: string; reason: string }
  | { kind: 'request.new'; identityId: IdentityId; allianceId: number; allianceTag: string; nickname: string }
  | {
      kind: 'event.reminder';
      occurrenceId: number;
      /** The emoji and the name, as the staff wrote them. */
      title: string;
      offsetMin: number;
      /** The alliances whose member role the reminder pinged on Discord. */
      allianceIds: readonly number[];
    }
  /** An announcement went out and its occurrence knows the message: the chat of the portal reads that row again. */
  | { kind: 'event.posted'; occurrenceId: number; messageId: string }
  | { kind: 'ticket.opened'; ticketId: number; channelId: string; authorId: IdentityId }
  | {
      kind: 'ticket.added';
      ticketId: number;
      channelId: string;
      identityId: IdentityId;
      hasDiscord: boolean;
      /** The plain name of who added them (TicketService.displayName). */
      by: string;
    }
  | {
      kind: 'ticket.closed';
      ticketId: number;
      channelId: string;
      authorId: IdentityId;
      authorHasDiscord: boolean;
      by: string;
      reason: string;
    }
  | {
      kind: 'suggestion.status';
      suggestionId: number;
      /** The author, only when they have no Discord: the others get the DM. */
      identityId: IdentityId;
      title: string;
      status: 'open' | 'under_review' | 'accepted' | 'rejected' | 'done';
      reason: string | null;
    }
  | { kind: 'portal.silenced'; identityId: IdentityId; until: Date; reason: string }
  | { kind: 'portal.unsilenced'; identityId: IdentityId }
  | { kind: 'portal.discordLinked'; identityId: IdentityId; discordName: string; discordUsername: string }
  /** A person of the portal took a Discord account (the Discord link route or the Discord link request route): their open tickets need its permission. */
  | { kind: 'portal.discordAttached'; identityId: IdentityId; discordUserId: string };

export type NoticeListener = (notice: Notice) => Promise<void>;

/**
 * Like AccountEvents: the modules that tell do not depend on the one that listens. A listener that throws is logged and
 * the next one still runs; `send` never fails the action that sent it.
 */
export class Notices {
  private readonly listeners = new Map<string, NoticeListener>();

  /** Returns what removes the listener (startPortalListeners). */
  on(module: string, listener: NoticeListener): () => void {
    if (this.listeners.has(module)) throw new Error(`Duplicate notice listener: ${module}`);
    this.listeners.set(module, listener);
    return () => {
      if (this.listeners.get(module) === listener) this.listeners.delete(module);
    };
  }

  async send(notice: Notice, logger: Logger): Promise<void> {
    for (const [module, listener] of this.listeners) {
      try {
        await listener(notice);
      } catch (err) {
        logger.warn({ err, module, kind: notice.kind }, 'a notice listener failed');
      }
    }
  }
}
