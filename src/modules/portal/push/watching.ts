import type { IdentityId } from '../../../core/identity/types.ts';

export const WATCH_TTL_MS = 90_000;

interface Watched {
  identityId: IdentityId;
  channelId: string;
  at: number;
}

/**
 * The channel each session has on screen: no push of a message of that channel to that
 * person. The tab says it with PUT /api/portal/watching when the channel or the visibility changes and every minute; a
 * word counts for 90 seconds, and only while the stream of the session is open. In memory: a restart forgets it, and
 * the tab says it again within a minute. Every word drops the sessions whose word is over or whose stream is closed,
 * so the map holds only what is open now.
 */
export class ChannelWatch {
  private readonly sessions = new Map<string, Watched>();
  private readonly streamOpen: (sessionKey: string) => boolean;

  constructor(streamOpen: (sessionKey: string) => boolean) {
    this.streamOpen = streamOpen;
  }

  set(sessionKey: string, identityId: IdentityId, channelId: string | null, now: number): void {
    if (channelId === null) this.sessions.delete(sessionKey);
    else this.sessions.set(sessionKey, { identityId, channelId, at: now });
    for (const [key, w] of this.sessions) {
      // The session just heard from may not have its stream open yet (the tab says it before it streams).
      if (key === sessionKey) continue;
      if (now - w.at >= WATCH_TTL_MS || !this.streamOpen(key)) this.sessions.delete(key);
    }
  }

  watching(identityId: IdentityId, channelId: string, now: number): boolean {
    for (const [key, w] of this.sessions) {
      if (w.identityId !== identityId || w.channelId !== channelId || now - w.at >= WATCH_TTL_MS) continue;
      if (this.streamOpen(key)) return true;
    }
    return false;
  }

  /** How many sessions are remembered (tests). */
  size(): number {
    return this.sessions.size;
  }
}
