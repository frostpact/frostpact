import { writeFile } from 'node:fs/promises';
import type { Logger } from './logger.ts';

export interface HeartbeatOptions {
  path: string;
  intervalMs: number;
  isHealthy: () => Promise<boolean>;
  pushUrl?: string;
  logger: Logger;
}

/** A health check pending for this many intervals is abandoned: the next beat starts a new one. */
const ABANDON_AFTER_INTERVALS = 3;

/**
 * Writes a timestamp file (read by the Docker healthcheck) while the bot is healthy. Returns a stop function.
 * One beat at a time, and one health check at a time: a check slower than the interval is waited for by the next
 * beats, never started again alongside it, and a beat that waited a whole interval counts as not healthy. A check
 * still pending after 3 intervals is abandoned and the beat starts a new one (a check that never settles would
 * otherwise make every later beat unhealthy); when the abandoned one settles, it is ignored.
 * The returned stop ends the beats and resolves once the beat in flight is over; that beat writes nothing more.
 * Awaiting it is optional (the shutdown does not wait: the beat can wait up to one interval for its check).
 */
export function startHeartbeat(opts: HeartbeatOptions): () => Promise<void> {
  let check: Promise<boolean> | null = null;
  let checkStartedAt = 0;
  let inFlight: Promise<void> | null = null;
  let stopped = false;
  const healthy = async (): Promise<boolean> => {
    if (check !== null && Date.now() - checkStartedAt >= ABANDON_AFTER_INTERVALS * opts.intervalMs) {
      opts.logger.warn('health check still pending: starting a new one');
      check = null;
    }
    if (check === null) {
      checkStartedAt = Date.now();
      const started: Promise<boolean> = opts
        .isHealthy()
        .catch((err: unknown) => {
          opts.logger.warn({ err }, 'health check failed');
          return false;
        })
        .finally(() => {
          // An abandoned check that settles late leaves the new one alone.
          if (check === started) check = null;
        });
      check = started;
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), opts.intervalMs);
    });
    try {
      return await Promise.race([check, late]);
    } finally {
      clearTimeout(timer);
    }
  };
  const beat = async () => {
    if (!(await healthy()) || stopped) return;
    await writeFile(opts.path, new Date().toISOString());
    if (opts.pushUrl && !stopped) await fetch(opts.pushUrl, { signal: AbortSignal.timeout(5000) });
  };
  const run = () => {
    if (inFlight !== null) return;
    inFlight = beat()
      .catch((err: unknown) => opts.logger.warn({ err }, 'heartbeat failed'))
      .finally(() => {
        inFlight = null;
      });
  };
  run();
  const timer = setInterval(run, opts.intervalMs);
  return async () => {
    stopped = true;
    clearInterval(timer);
    await inFlight;
  };
}
