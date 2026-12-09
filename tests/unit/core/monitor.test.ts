import { Gauge, Registry } from '@prometheus-io/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HealthState } from '../../../src/core/health.ts';
import type { HttpServer } from '../../../src/core/http.ts';
import type { Logger } from '../../../src/core/logger.ts';
import { createMonitorServer } from '../../../src/core/monitor.ts';

const NOW = 1_000_000;
const MAX_AGE = 90_000;
const HEALTHY: HealthState = { ok: true, ready: true, discord: true, database: true, at: NOW };

const servers: HttpServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.stop()));
});

async function serve(health: () => HealthState | null, metrics = new Registry(), now = () => NOW) {
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  const server = createMonitorServer({
    logger: log as unknown as Logger,
    health,
    metrics,
    now,
    maxAgeMs: MAX_AGE,
  });
  servers.push(server);
  const port = await server.start(0, '127.0.0.1');
  return (path: string) => `http://127.0.0.1:${port}${path}`;
}

describe('the monitor listener', () => {
  it('answers /healthz with 503 before the first health check', async () => {
    const url = await serve(() => null);
    const res = await fetch(url('/healthz'));
    expect(res.status).toBe(503);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await res.json()).toEqual({ status: 'starting' });
  });

  it('answers /healthz with 200 while every part holds', async () => {
    const url = await serve(() => HEALTHY);
    const res = await fetch(url('/healthz'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('answers /healthz with 503 and the parts that fail, nothing more', async () => {
    const url = await serve(() => ({ ok: false, ready: true, discord: false, database: false, at: NOW }));
    const res = await fetch(url('/healthz'));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'unhealthy', failing: ['discord', 'database'] });
  });

  it('answers /healthz with 503 stale when the last health check is too old', async () => {
    const url = await serve(
      () => HEALTHY,
      new Registry(),
      () => NOW + MAX_AGE + 1,
    );
    const res = await fetch(url('/healthz'));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'stale' });
  });

  it('does not call a health check exactly at the age limit stale', async () => {
    const url = await serve(
      () => HEALTHY,
      new Registry(),
      () => NOW + MAX_AGE,
    );
    expect((await fetch(url('/healthz'))).status).toBe(200);
  });

  it('answers from the last health check at every request', async () => {
    let state: HealthState | null = null;
    const url = await serve(() => state);
    expect((await fetch(url('/healthz'))).status).toBe(503);
    state = HEALTHY;
    expect((await fetch(url('/healthz'))).status).toBe(200);
  });

  it('serves the metrics in the Prometheus text format', async () => {
    const metrics = new Registry();
    new Gauge({ name: 'frostpact_test_value', help: 'A value.', registers: [metrics] }).set(3);
    const url = await serve(() => HEALTHY, metrics);
    const res = await fetch(url('/metrics'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/plain; version=0.0.4; charset=utf-8');
    expect(await res.text()).toContain('\nfrostpact_test_value 3\n');
  });

  it('serves nothing else', async () => {
    const url = await serve(() => HEALTHY);
    expect((await fetch(url('/healthz'), { method: 'POST' })).status).toBe(405);
    expect((await fetch(url('/'))).status).toBe(404);
    expect((await fetch(url('/webhooks/kofi'), { method: 'POST' })).status).toBe(404);
  });
});
