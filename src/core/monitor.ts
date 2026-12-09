import type { Registry } from '@prometheus-io/client';
import { failingParts, type HealthState } from './health.ts';
import { HttpServer, type HttpResponse } from './http.ts';
import type { Logger } from './logger.ts';

export const HEALTHZ_PATH = '/healthz';
export const METRICS_PATH = '/metrics';
const JSON_TYPE = 'application/json; charset=utf-8';

/**
 * The answer of /healthz, from the last health check and the time: a probe never starts a check of its own. A check
 * older than `maxAgeMs` is stale: the checks stopped, and the state they left says nothing about now.
 */
export function healthAnswer(state: HealthState | null, now: number, maxAgeMs: number): HttpResponse {
  const json = (status: number, body: object): HttpResponse => ({
    status,
    contentType: JSON_TYPE,
    body: JSON.stringify(body),
  });
  if (state === null) return json(503, { status: 'starting' });
  if (now - state.at > maxAgeMs) return json(503, { status: 'stale' });
  if (state.ok) return json(200, { status: 'ok' });
  return json(503, { status: 'unhealthy', failing: failingParts(state) });
}

/**
 * The listener of MONITOR_PORT: GET /healthz and GET /metrics, nothing else. It runs whatever the modules, and is meant
 * for the network of the containers only: the compose file does not publish it and no tunnel may route it. Like the
 * webhook listener it never logs a body, a query string or a header.
 */
export function createMonitorServer(deps: {
  logger: Logger;
  health: () => HealthState | null;
  metrics: Registry;
  /** The clock /healthz measures the age of the last check with. */
  now: () => number;
  /** A check older than this is stale. */
  maxAgeMs: number;
}): HttpServer {
  const server = new HttpServer(deps.logger);
  server.route('GET', HEALTHZ_PATH, async () => healthAnswer(deps.health(), deps.now(), deps.maxAgeMs));
  server.route('GET', METRICS_PATH, async () => ({
    status: 200,
    contentType: deps.metrics.contentType,
    body: await deps.metrics.metrics(),
  }));
  return server;
}
