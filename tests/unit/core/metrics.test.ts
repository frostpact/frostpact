import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { RESTEvents, type REST } from 'discord.js';
import { Gauge, Registry } from '@prometheus-io/client';
import { describe, expect, it, vi } from 'vitest';
import type { HealthState } from '../../../src/core/health.ts';
import type { Logger } from '../../../src/core/logger.ts';
import {
  cachedGauge,
  countRateLimits,
  createMetrics,
  healthMetrics,
  logCounter,
  packageVersion,
} from '../../../src/core/metrics.ts';

function fakeLogger() {
  return { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
}

/** The sample lines of one metric in a scrape, without its HELP and TYPE lines. */
async function samples(registry: Registry, name: string): Promise<string[]> {
  return (await registry.metrics())
    .split('\n')
    .filter((line) => line.startsWith(`${name} `) || line.startsWith(`${name}{`));
}

describe('createMetrics', () => {
  it('has the metrics of the process and the build, every name starting with frostpact_', async () => {
    const registry = createMetrics({ version: '1.2.3', gitSha: 'abc123' });
    expect(await samples(registry, 'frostpact_build_info')).toEqual([
      'frostpact_build_info{version="1.2.3",git_sha="abc123"} 1',
    ]);
    const text = await registry.metrics();
    expect(text).toMatch(/^frostpact_process_cpu_seconds_total \d/m);
    expect(text).toMatch(/^frostpact_nodejs_heap_size_used_bytes \d/m);
    const names = registry.getMetricsAsArray().map((metric) => metric.name);
    expect(names.filter((name) => !name.startsWith('frostpact_'))).toEqual([]);
  });

  it('reads the version of package.json', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    expect(packageVersion()).toBe(pkg.version);
  });
});

describe('cachedGauge', () => {
  it('reads at most once per cache period, sharing a read in flight', async () => {
    const registry = new Registry();
    let at = 0;
    const read = vi.fn(async () => [{ labels: { feature: 'translate' }, value: 1.5 }]);
    cachedGauge({
      registry,
      name: 'frostpact_test_spend',
      help: 'Test.',
      labelNames: ['feature'],
      read,
      logger: fakeLogger() as unknown as Logger,
      cacheMs: 60_000,
      now: () => at,
    });
    await Promise.all([registry.metrics(), registry.metrics()]);
    expect(read).toHaveBeenCalledTimes(1);
    at = 59_999;
    expect(await samples(registry, 'frostpact_test_spend')).toEqual([
      'frostpact_test_spend{feature="translate"} 1.5',
    ]);
    expect(read).toHaveBeenCalledTimes(1);
    at = 60_000;
    await registry.metrics();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('leaves out a metric whose read fails, keeps the rest of the scrape, and warns once per cache period', async () => {
    const registry = new Registry();
    const logger = fakeLogger();
    new Gauge({ name: 'frostpact_test_other', help: 'Other.', registers: [registry] }).set(7);
    cachedGauge({
      registry,
      name: 'frostpact_test_failures',
      help: 'Test.',
      read: async () => {
        throw new Error('database down');
      },
      logger: logger as unknown as Logger,
      now: () => 0,
    });
    const text = await registry.metrics();
    expect(text).toContain('\nfrostpact_test_other 7\n');
    expect(text).toContain('# TYPE frostpact_test_failures gauge');
    // A gauge without labels is not left at 0: it has no sample at all.
    expect(await samples(registry, 'frostpact_test_failures')).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ metric: 'frostpact_test_failures' }),
      'metric not collected',
    );
  });

  it('leaves out a metric whose read does not answer in time', async () => {
    const registry = new Registry();
    const logger = fakeLogger();
    cachedGauge({
      registry,
      name: 'frostpact_test_slow',
      help: 'Test.',
      read: () => new Promise<never>(() => undefined),
      logger: logger as unknown as Logger,
      timeoutMs: 20,
    });
    expect(await samples(registry, 'frostpact_test_slow')).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('drops the old values when a later read fails', async () => {
    const registry = new Registry();
    let at = 0;
    let fail = false;
    cachedGauge({
      registry,
      name: 'frostpact_test_value',
      help: 'Test.',
      read: async () => {
        if (fail) throw new Error('database down');
        return [{ labels: {}, value: 4 }];
      },
      logger: fakeLogger() as unknown as Logger,
      cacheMs: 10,
      now: () => at,
    });
    expect(await samples(registry, 'frostpact_test_value')).toEqual(['frostpact_test_value 4']);
    fail = true;
    at = 10;
    expect(await samples(registry, 'frostpact_test_value')).toEqual([]);
  });
});

describe('countRateLimits', () => {
  it('counts the requests to Discord that waited for a rate limit, the global ones apart, from 0', async () => {
    const registry = new Registry();
    const rest = new EventEmitter();
    countRateLimits(registry, rest as unknown as REST);
    expect(await samples(registry, 'frostpact_discord_rate_limited_total')).toEqual([
      'frostpact_discord_rate_limited_total{global="false"} 0',
      'frostpact_discord_rate_limited_total{global="true"} 0',
    ]);
    rest.emit(RESTEvents.RateLimited, { global: false });
    rest.emit(RESTEvents.RateLimited, { global: false });
    rest.emit(RESTEvents.RateLimited, { global: true });
    expect(await samples(registry, 'frostpact_discord_rate_limited_total')).toEqual([
      'frostpact_discord_rate_limited_total{global="false"} 2',
      'frostpact_discord_rate_limited_total{global="true"} 1',
    ]);
  });
});

describe('logCounter', () => {
  it('counts the lines at warn, error and fatal, from 0', async () => {
    const registry = new Registry();
    const count = logCounter(registry);
    expect(await samples(registry, 'frostpact_log_messages_total')).toEqual([
      'frostpact_log_messages_total{level="warn"} 0',
      'frostpact_log_messages_total{level="error"} 0',
      'frostpact_log_messages_total{level="fatal"} 0',
    ]);
    for (const level of [20, 30, 40, 50, 50, 60]) count(level);
    expect(await samples(registry, 'frostpact_log_messages_total')).toEqual([
      'frostpact_log_messages_total{level="warn"} 1',
      'frostpact_log_messages_total{level="error"} 2',
      'frostpact_log_messages_total{level="fatal"} 1',
    ]);
  });
});

describe('healthMetrics', () => {
  it('shows each part of the last health check, 0 before the first one, and the ping of Discord in seconds', async () => {
    const registry = new Registry();
    let state: HealthState | null = null;
    let ping = -1;
    healthMetrics(registry, { health: () => state, ping: () => ping });
    const lines = async () =>
      (await registry.metrics()).split('\n').filter((line) => line.startsWith('frostpact_'));
    expect(await lines()).toEqual([
      'frostpact_ready 0',
      'frostpact_discord_connected 0',
      'frostpact_database_up 0',
    ]);
    state = { ok: false, ready: true, discord: false, database: true, at: 0 };
    ping = 42;
    expect(await lines()).toEqual([
      'frostpact_ready 1',
      'frostpact_discord_connected 0',
      'frostpact_database_up 1',
      'frostpact_discord_ping_seconds 0.042',
    ]);
  });
});
