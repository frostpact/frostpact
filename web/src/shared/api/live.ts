import type { LiveInvalidate } from '@api/core';
import { underBase } from '@shared/basePath';

/** The part of EventSource the panel uses: a fake one in the tests. */
export interface EventSourceLike {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
  close(): void;
}

export interface LiveOptions {
  /** A function is asked at every open, so a reopened stream can carry where it left off (`?after=`). */
  url: string | (() => string);
  onInvalidate: (groups: string[]) => void;
  onSignedOut: () => void;
  /** The stream closed for good (an HTTP error, a 401 among them): the area checks that its session is alive. */
  onClosed?: () => void;
  /** The stream is open again after a drop or a reopen: the invalidations of the gap were missed. */
  onReconnected?: () => void;
  /** Other named events of the stream: the data and the `id` of the last event the browser saw. */
  events?: Record<string, (data: string, lastEventId: string) => void>;
  open?: (url: string) => EventSourceLike;
}

/** EventSource.CLOSED: the browser gave up on the stream and will not reconnect by itself. */
const CLOSED = 2;
/** The waits before opening a closed stream again: 5 s, doubled each time, at most 30 s. */
export const REOPEN_FIRST_MS = 5_000;
export const REOPEN_MAX_MS = 30_000;

/**
 * The stream of an area: `invalidate` gives the query groups to read again, `signed_out`
 * ends the session. The browser reconnects a dropped connection by itself, but an HTTP error (a 502 while the bot
 * restarts after a deploy) closes an EventSource for good: then the stream is opened again after 5 s, 10 s, 20 s,
 * then every 30 s, back to 5 s once it opens or a message arrives. Never after `signed_out` or once the returned
 * function closed it. `onClosed` runs each time the stream closes for good, `onReconnected` each time it opens again
 * after an error.
 */
export function connectLive(opts: LiveOptions): () => void {
  const open = opts.open ?? ((url) => new EventSource(url, { withCredentials: true }) as EventSourceLike);
  let source: EventSourceLike | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let wait = REOPEN_FIRST_MS;
  let stopped = false;
  /** An error came since the last open: the next open is a reconnection. */
  let dropped = false;

  const stop = () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    source?.close();
  };
  const connect = () => {
    timer = null;
    const current = open(underBase(typeof opts.url === 'function' ? opts.url() : opts.url));
    source = current;
    current.addEventListener('open', () => {
      wait = REOPEN_FIRST_MS;
      if (!dropped) return;
      dropped = false;
      opts.onReconnected?.();
    });
    current.addEventListener('invalidate', (event) => {
      wait = REOPEN_FIRST_MS;
      try {
        const { groups } = JSON.parse(event.data) as LiveInvalidate;
        if (Array.isArray(groups) && groups.length > 0)
          opts.onInvalidate(groups.filter((g) => typeof g === 'string'));
      } catch {
        // A message the panel does not understand: the queries stay as they are until the focus or the stale time.
      }
    });
    for (const [name, handler] of Object.entries(opts.events ?? {})) {
      current.addEventListener(name, (event) => {
        wait = REOPEN_FIRST_MS;
        try {
          handler(event.data, event.lastEventId);
        } catch {
          // A message the area does not understand (or a handler that failed) must not close the stream.
        }
      });
    }
    current.addEventListener('signed_out', () => {
      stop();
      opts.onSignedOut();
    });
    current.addEventListener('error', () => {
      if (stopped) return;
      dropped = true;
      if (timer !== null || current.readyState !== CLOSED) return;
      opts.onClosed?.();
      timer = setTimeout(connect, wait);
      wait = Math.min(wait * 2, REOPEN_MAX_MS);
    });
  };
  connect();
  return stop;
}
