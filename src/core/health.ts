import { writeFile } from 'node:fs/promises';
import type { Logger } from './logger.ts';

/** The parts of the health of the bot, in the order /healthz names them. */
export const HEALTH_PARTS = ['ready', 'discord', 'database'] as const;
export type HealthPart = (typeof HEALTH_PARTS)[number];

/** How often the bot checks its health. */
export const HEALTH_INTERVAL_MS = 30_000;

/** One health check: each part, and `ok` when every part holds. */
export interface HealthState {
  ok: boolean;
  ready: boolean;
  discord: boolean;
  database: boolean;
  /** When the check was made, in ms since the epoch (the clock of the monitor). */
  at: number;
}

/** How a check reads each part. Only the database is asked over the network. */
export interface HealthProbe {
  /** The start is over (commands registered, scheduler running); false again from the shutdown. */
  ready: () => boolean;
  /** The gateway connection to Discord is ready. */
  discord: () => boolean;
  /** The database answers. A rejection counts as down. */
  database: () => Promise<boolean>;
}

export interface HealthMonitorOptions {
  intervalMs: number;
  probe: HealthProbe;
  /** Deprecated: touched after every healthy check, for the health checks that still read the file. */
  heartbeatPath?: string;
  /** Called with GET after every healthy check (a push monitor). */
  pushUrl?: string;
  logger: Logger;
  /** The clock stamped on each check; `Date.now` by default. */
  now?: () => number;
}

export interface HealthMonitor {
  /** The last check; null before the first one is over. */
  current(): HealthState | null;
  /** Ends the checks and resolves once the check in flight is over; that check records and writes nothing. */
  stop(): Promise<void>;
}

/** A database check pending for this many intervals is abandoned: the next health check starts a new one. */
const ABANDON_AFTER_INTERVALS = 3;

/** The parts that fail, in the order of HEALTH_PARTS. */
export function failingParts(state: HealthState): HealthPart[] {
  return HEALTH_PARTS.filter((part) => !state[part]);
}

/**
 * Checks the health of the bot every interval and keeps the result, which /healthz and the metrics read. After a
 * healthy check it also touches the heartbeat file and calls the push URL.
 * One check at a time, and one database query at a time: a query slower than the interval is waited for by the next
 * checks, never started again alongside it, and a check that waited a whole interval counts the database as down. A
 * query still pending after 3 intervals is abandoned and the check starts a new one (a query that never settles would
 * otherwise make every later check unhealthy); when the abandoned one settles, it is ignored.
 * The returned stop ends the checks and resolves once the check in flight is over; that check records and writes
 * nothing more. Awaiting it is optional (the shutdown does not wait: the check can wait up to one interval for the
 * database).
 */
export function startHealthMonitor(opts: HealthMonitorOptions): HealthMonitor {
  const now = opts.now ?? Date.now;
  let query: Promise<boolean> | null = null;
  let queryStartedAt = 0;
  let inFlight: Promise<void> | null = null;
  let stopped = false;
  let last: HealthState | null = null;
  const database = async (): Promise<boolean> => {
    if (query !== null && Date.now() - queryStartedAt >= ABANDON_AFTER_INTERVALS * opts.intervalMs) {
      opts.logger.warn('health check still pending: starting a new one');
      query = null;
    }
    if (query === null) {
      queryStartedAt = Date.now();
      const started: Promise<boolean> = opts.probe
        .database()
        .catch((err: unknown) => {
          opts.logger.warn({ err }, 'health check failed');
          return false;
        })
        .finally(() => {
          // An abandoned query that settles late leaves the new one alone.
          if (query === started) query = null;
        });
      query = started;
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), opts.intervalMs);
    });
    try {
      return await Promise.race([query, late]);
    } finally {
      clearTimeout(timer);
    }
  };
  const check = async () => {
    const databaseUp = await database();
    if (stopped) return;
    const ready = opts.probe.ready();
    const discord = opts.probe.discord();
    last = { ok: ready && discord && databaseUp, ready, discord, database: databaseUp, at: now() };
    if (!last.ok) return;
    if (opts.heartbeatPath) await writeFile(opts.heartbeatPath, new Date().toISOString());
    if (opts.pushUrl && !stopped) await fetch(opts.pushUrl, { signal: AbortSignal.timeout(5000) });
  };
  const run = () => {
    if (inFlight !== null) return;
    inFlight = check()
      .catch((err: unknown) => opts.logger.warn({ err }, 'heartbeat failed'))
      .finally(() => {
        inFlight = null;
      });
  };
  run();
  const timer = setInterval(run, opts.intervalMs);
  return {
    current: () => last,
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await inFlight;
    },
  };
}
