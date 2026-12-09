import { readFileSync } from 'node:fs';
import { RESTEvents, type REST } from 'discord.js';
import { collectDefaultMetrics, Counter, Gauge, Registry } from '@prometheus-io/client';
import type { HealthState } from './health.ts';
import type { Logger } from './logger.ts';

/** Every metric of the bot starts with this. */
export const METRIC_PREFIX = 'frostpact_';
/** A value read from the database is read again after this long: a scrape stays cheap whatever its interval. */
export const METRIC_CACHE_MS = 60_000;
/** A read slower than this is left out of the scrape: a scraper gives up after about 10 seconds. */
export const METRIC_READ_TIMEOUT_MS = 5_000;

/** The version in package.json, which the image keeps next to src/. */
export function packageVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
    version?: unknown;
  };
  return typeof pkg.version === 'string' ? pkg.version : 'unknown';
}

/**
 * The registry of GET /metrics, with the metrics of the process (memory, CPU, event loop, garbage collection) and the
 * build. The core and the modules add their own: no value or label may hold personal data or the name of the server.
 */
export function createMetrics(build: { version: string; gitSha: string }): Registry {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry, prefix: METRIC_PREFIX });
  new Gauge({
    name: 'frostpact_build_info',
    help: 'Always 1: the version and the commit of the running bot.',
    labelNames: ['version', 'git_sha'],
    registers: [registry],
  }).set({ version: build.version, git_sha: build.gitSha }, 1);
  return registry;
}

/** One sample of a gauge read from a slow source. */
export interface Sample<L extends string> {
  labels: Partial<Record<L, string>>;
  value: number;
}

export interface CachedGaugeOptions<L extends string> {
  registry: Registry;
  name: string;
  help: string;
  labelNames?: readonly L[];
  /** The samples, from the database or another slow source. */
  read: () => Promise<Sample<L>[]>;
  logger: Logger;
  cacheMs?: number;
  timeoutMs?: number;
  /** Milliseconds; the tests move it. */
  now?: () => number;
}

/** Drops every sample of a gauge: a scrape then shows only its HELP and TYPE lines. */
function clear<L extends string>(gauge: Gauge<L>): void {
  gauge.reset();
  // reset() puts a gauge without labels back at 0, a value nobody measured.
  (gauge as unknown as Gauge<string>).remove({});
}

/**
 * A gauge whose samples come from a slow source: read at most once every `cacheMs` (a read in flight is shared by the
 * scrapes) and given up after `timeoutMs`. The client fails the whole scrape when one collector throws: here a read
 * that fails or does not answer in time is logged and leaves this gauge without samples until the next read, and the
 * rest of the scrape goes on. A failure is kept as long as a value, so it is logged at most once per `cacheMs`.
 */
export function cachedGauge<L extends string = never>(opts: CachedGaugeOptions<L>): Gauge<L> {
  const cacheMs = opts.cacheMs ?? METRIC_CACHE_MS;
  const timeoutMs = opts.timeoutMs ?? METRIC_READ_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  let last: { at: number; samples: Promise<Sample<L>[] | null> } | null = null;
  const read = async (): Promise<Sample<L>[] | null> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs);
    });
    try {
      return await Promise.race([opts.read(), late]);
    } catch (err) {
      opts.logger.warn({ err, metric: opts.name }, 'metric not collected');
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  return new Gauge<L>({
    name: opts.name,
    help: opts.help,
    labelNames: opts.labelNames ?? [],
    registers: [opts.registry],
    async collect() {
      const at = now();
      if (last === null || at - last.at >= cacheMs) last = { at, samples: read() };
      const samples = await last.samples;
      clear(this);
      // The client types its labels with a conditional type that TypeScript cannot resolve for a generic L.
      const loose = this as unknown as Gauge<string>;
      for (const sample of samples ?? []) loose.set(sample.labels as Record<string, string>, sample.value);
    },
  });
}

/**
 * The requests to Discord that waited for a rate limit: discord.js emits `rateLimited` when a request waits for a limit
 * it knows. The global limit, which holds every request, is counted apart.
 */
export function countRateLimits(registry: Registry, rest: REST): void {
  const counter = new Counter({
    name: 'frostpact_discord_rate_limited_total',
    help: 'Requests to Discord that waited for a rate limit; global="true" for the global limit.',
    labelNames: ['global'],
    registers: [registry],
  });
  for (const global of ['false', 'true']) counter.inc({ global }, 0);
  rest.on(RESTEvents.RateLimited, (info) => counter.inc({ global: String(info.global) }));
}

/** The levels of pino that are counted, by their number. */
const COUNTED_LEVELS: Readonly<Record<number, string>> = { 40: 'warn', 50: 'error', 60: 'fatal' };

/**
 * The lines the logger writes at warn, error and fatal, for the `onLine` of createLogger. A level that LOG_LEVEL turns
 * off writes nothing and counts nothing.
 */
export function logCounter(registry: Registry): (level: number) => void {
  const counter = new Counter({
    name: 'frostpact_log_messages_total',
    help: 'Log lines written at warn, error and fatal (a level turned off by LOG_LEVEL is not counted).',
    labelNames: ['level'],
    registers: [registry],
  });
  for (const level of Object.values(COUNTED_LEVELS)) counter.inc({ level }, 0);
  return (level) => {
    const name = COUNTED_LEVELS[level];
    if (name !== undefined) counter.inc({ level: name });
  };
}

/**
 * The parts of the last health check, 0 before the first one, and the latency of the gateway (no value before discord.js
 * has one: -1 before the first heartbeat, NaN without a shard).
 */
export function healthMetrics(
  registry: Registry,
  read: { health: () => HealthState | null; ping: () => number },
): void {
  const part = (name: string, help: string, pick: (state: HealthState) => boolean) =>
    new Gauge({
      name,
      help,
      registers: [registry],
      collect() {
        const state = read.health();
        this.set(state !== null && pick(state) ? 1 : 0);
      },
    });
  part(
    'frostpact_ready',
    'Whether the start was over at the last health check (0 before the first one).',
    (s) => s.ready,
  );
  part(
    'frostpact_discord_connected',
    'Whether Discord was connected at the last health check.',
    (s) => s.discord,
  );
  part('frostpact_database_up', 'Whether the database answered the last health check.', (s) => s.database);
  new Gauge({
    name: 'frostpact_discord_ping_seconds',
    help: 'The latency of the gateway connection to Discord.',
    registers: [registry],
    collect() {
      const ms = read.ping();
      clear(this);
      if (Number.isFinite(ms) && ms >= 0) this.set(ms / 1000);
    },
  });
}
