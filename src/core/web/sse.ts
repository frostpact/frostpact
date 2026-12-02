import type { Context } from 'hono';
import { streamSSE, type SSEStreamingApi } from 'hono/streaming';
import type { LiveBus, LiveEvent } from '../live.ts';
import type { Logger } from '../logger.ts';
import { ApiError, webStrings } from './errors.ts';
import { RateLimiter } from './security.ts';

export interface SseHubOptions {
  live: LiveBus;
  logger: Logger;
  /** The query groups an event invalidates; empty: nothing is sent. */
  groupsOf: (event: LiveEvent) => readonly string[];
  perSession?: number;
  total?: number;
  opensPerMinute?: number;
  pingMs?: number;
  recheckMs?: number;
  batchMs?: number;
  /** Feed messages of one stream waiting to be written (a slow client); over it the stream is closed and the tab reconnects. */
  maxQueued?: number;
  /** How long a close waits for a client that does not read before the stream is aborted. */
  closeMs?: number;
}

/** One server-sent event of a feed. */
export interface SseMessage {
  event: string;
  data: string;
  id?: string;
}

/**
 * What a stream sends besides the invalidations: `direct` turns a live event into messages for this
 * stream only, `replay` is what the tab missed, written before the live events.
 */
export interface StreamFeed {
  /**
   * Cheap: false for an event this stream never sends, so it does not count against the queue. A promise (a decision
   * that needs a fresh read) keeps the order of the events: the accepted ones after it wait for it, the rejected ones
   * do not. It must settle without network I/O (a local read or a computation), because the events behind it wait.
   */
  accepts?: (event: LiveEvent) => boolean | Promise<boolean>;
  direct?: (event: LiveEvent) => SseMessage[] | Promise<SseMessage[]>;
  replay?: () => Promise<SseMessage[]>;
}

/** What a stream checks every minute: false = the session is over, the tab gets `signed_out`. */
export type SessionCheck = () => Promise<boolean>;

interface Connection {
  sessionKey: string;
  close: () => Promise<void>;
}

/**
 * The open streams of an area: a `retry` first, a ping every 25 s, the groups of the
 * events at most once a second, a session check every minute. Limits: 3 per session, 100 in all, 10 opened per
 * minute per session.
 */
export class SseHub {
  private readonly opts: Required<SseHubOptions>;
  private readonly connections = new Set<Connection>();
  private readonly opens: RateLimiter;

  constructor(opts: SseHubOptions) {
    this.opts = {
      perSession: 3,
      total: 100,
      opensPerMinute: 10,
      pingMs: 25_000,
      recheckMs: 60_000,
      batchMs: 1000,
      maxQueued: 100,
      closeMs: 1000,
      ...opts,
    };
    this.opens = new RateLimiter(this.opts.opensPerMinute, 60_000);
  }

  size(): number {
    return this.connections.size;
  }

  /** A stream of this session is open now: a channel counts as watched only while its tab streams. */
  hasStream(sessionKey: string): boolean {
    for (const c of this.connections) if (c.sessionKey === sessionKey) return true;
    return false;
  }

  /** The stream of one tab; a 429 when the session or the bot is over a limit. */
  open(c: Context, sessionKey: string, check: SessionCheck, feed: StreamFeed = {}): Response {
    const mine = [...this.connections].filter((x) => x.sessionKey === sessionKey).length;
    if (
      mine >= this.opts.perSession ||
      this.connections.size >= this.opts.total ||
      !this.opens.take(sessionKey).ok
    ) {
      throw new ApiError(429, 'rate_limited', webStrings.tooManyStreams);
    }
    const response = streamSSE(c, (stream) => this.run(stream, sessionKey, check, feed));
    response.headers.set('Cache-Control', 'no-cache, no-transform');
    response.headers.set('X-Accel-Buffering', 'no');
    return response;
  }

  /** Before the listener stops: every stream ends, so close() does not wait for them. */
  async closeAll(): Promise<void> {
    await Promise.all([...this.connections].map((x) => x.close()));
  }

  private async run(
    stream: SSEStreamingApi,
    sessionKey: string,
    check: SessionCheck,
    feed: StreamFeed,
  ): Promise<void> {
    const pending = new Set<string>();
    let flushTimer: NodeJS.Timeout | undefined;
    let finished: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      finished = resolve;
    });
    const flush = async () => {
      flushTimer = undefined;
      if (pending.size === 0) return;
      const groups = [...pending].sort();
      pending.clear();
      await stream.writeSSE({ event: 'invalidate', data: JSON.stringify({ groups }) });
    };
    // The events of the feed one after the other: a slow one never overtakes the next. A client
    // that does not read lets them pile up: past maxQueued the stream ends and the tab reconnects with Last-Event-ID.
    let writing: Promise<void> = Promise.resolve();
    let queued = 0;
    let closed = false;
    const write = (messages: () => SseMessage[] | Promise<SseMessage[]>) => {
      if (queued >= this.opts.maxQueued) {
        void connection.close();
        return;
      }
      queued++;
      writing = writing
        .then(async () => {
          if (closed) return;
          for (const m of await messages()) await stream.writeSSE(m);
        })
        .catch((err: unknown) => this.opts.logger.warn({ err }, 'stream event failed'))
        .finally(() => {
          queued--;
        });
    };
    // While the replay is read the live events wait here, then go out without the ones the replay already had.
    let held: LiveEvent[] | null = feed.replay ? [] : null;
    // The ids the replay sent (at most what the replay holds): a live message with one of them is never repeated.
    const replayed = new Set<string>();
    const fresh = (messages: SseMessage[]) =>
      replayed.size === 0 ? messages : messages.filter((m) => m.id === undefined || !replayed.has(m.id));
    let deciding = 0;
    let decisions: Promise<void> = Promise.resolve();
    const unsubscribe = this.opts.live.subscribe((event) => {
      for (const g of this.opts.groupsOf(event)) pending.add(g);
      if (pending.size > 0 && flushTimer === undefined)
        flushTimer = setTimeout(() => void flush(), this.opts.batchMs);
      if (!feed.direct) return;
      const dispatch = (accepted: boolean) => {
        if (!accepted || closed) return;
        if (held) {
          if (held.length >= this.opts.maxQueued) void connection.close();
          else held.push(event);
        } else write(async () => fresh(await feed.direct!(event)));
      };
      const decided = feed.accepts ? feed.accepts(event) : true;
      // Once a decision is pending, the next events wait behind it, so the order of the events never changes.
      // A rejected event has no order to keep: it leaves at once, whatever is pending.
      if (decided === false) return;
      if (decided === true && deciding === 0) return dispatch(true);
      deciding++;
      const settled = Promise.resolve(decided).catch((err: unknown) => {
        this.opts.logger.warn({ err }, 'stream accepts failed');
        return false;
      });
      decisions = decisions
        .then(() => settled)
        .then((accepted) => {
          deciding--;
          dispatch(accepted);
        });
    });
    const ping = setInterval(() => void stream.write(': ping\n\n'), this.opts.pingMs);
    const recheck = setInterval(() => {
      void check()
        .then(async (alive) => {
          if (alive) return;
          await stream.writeSSE({ event: 'signed_out', data: '{}' });
          await connection.close();
        })
        .catch((err: unknown) => this.opts.logger.warn({ err }, 'stream session check failed'));
    }, this.opts.recheckMs);
    const connection: Connection = {
      sessionKey,
      close: async () => {
        if (!this.connections.delete(connection)) return;
        closed = true;
        unsubscribe();
        clearInterval(ping);
        clearInterval(recheck);
        if (flushTimer) clearTimeout(flushTimer);
        // A client that does not read keeps close() pending: after closeMs the stream is aborted instead.
        let timer: NodeJS.Timeout | undefined;
        const gone = new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            stream.abort();
            resolve();
          }, this.opts.closeMs);
        });
        await Promise.race([stream.close().catch(() => {}), gone]);
        clearTimeout(timer);
        finished();
      },
    };
    this.connections.add(connection);
    stream.onAbort(() => void connection.close());
    await stream.write('retry: 5000\n\n');
    if (feed.replay) {
      write(async () => {
        const messages = await feed.replay!();
        for (const m of messages) if (m.id !== undefined) replayed.add(m.id);
        return messages;
      });
      write(async () => {
        const events = held ?? [];
        held = null;
        const out: SseMessage[] = [];
        for (const event of events) {
          out.push(...fresh((await feed.direct?.(event)) ?? []));
        }
        return out;
      });
    }
    await done;
  }
}
