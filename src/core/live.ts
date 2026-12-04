import type { IdentityId } from './identity/types.ts';
import type { Logger } from './logger.ts';

/** What changed in the bot, without data: the panel only learns which queries to re-read. */
export interface AuditLiveEvent {
  kind: 'audit';
  action: string;
  allianceId: number | null;
  /** The person a change is about, for the streams of that person only (nothing else travels). */
  subject?: IdentityId;
}

export type ChatEventType = 'message' | 'edit' | 'delete' | 'reaction';

/**
 * A message of the chat of the portal changed: the streams of the portal read the row and send it
 * to the sessions that see the channel. No content travels on the bus.
 */
export interface ChatLiveEvent {
  kind: 'chat';
  type: ChatEventType;
  channelId: string;
  /** bridge_messages.id */
  messageId: number;
  /** Null: everyone who sees the channel; an identity: only the author (a message sending or failed). */
  onlyFor: IdentityId | null;
}

/** A notification of the portal was written for a person: the stream of that person reads it. */
export interface NoticeLiveEvent {
  kind: 'notice';
  identityId: IdentityId;
  /** portal_notifications.id */
  notificationId: number;
}

/** The posts of a linked forum, or its settings, changed: the portal reads the forum again. No content travels. */
export interface ForumLiveEvent {
  kind: 'forum';
  forumId: string;
}

export type LiveEvent = AuditLiveEvent | ChatLiveEvent | NoticeLiveEvent | ForumLiveEvent;
export type LiveListener = (event: LiveEvent) => void;

/** An in-process, synchronous bus without persistence: the audit log publishes, SSE listens. */
export class LiveBus {
  private readonly logger: Logger;
  private readonly listeners = new Set<LiveListener>();

  constructor(logger: Logger) {
    this.logger = logger;
  }

  /** A listener that throws is logged and skipped: it never fails the action that published. */
  publish(event: LiveEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (err) {
        this.logger.warn(
          {
            err,
            kind: event.kind,
            action:
              event.kind === 'audit'
                ? event.action
                : event.kind === 'chat'
                  ? event.type
                  : event.kind === 'forum'
                    ? 'forum'
                    : 'notice',
          },
          'live listener failed',
        );
      }
    }
  }

  subscribe(listener: LiveListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** How many listeners are subscribed (tests, the SSE limits). */
  size(): number {
    return this.listeners.size;
  }
}
