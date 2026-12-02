import { createServer } from 'node:net';
import { Hono } from 'hono';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { LiveBus } from '../../../../src/core/live.ts';
import {
  HEADERS_TIMEOUT_MS,
  KEEP_ALIVE_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
  WebListeners,
} from '../../../../src/core/web/listeners.ts';
import { SseHub } from '../../../../src/core/web/sse.ts';

const logger = pino({ level: 'silent' });
let running: WebListeners | null = null;
afterEach(async () => {
  await running?.stop();
  running = null;
});

/** Reads the stream until `until` matches what arrived, or fails after `ms`. */
async function readUntil(body: ReadableStream<Uint8Array>, until: RegExp, ms = 3000): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + ms;
  while (!until.test(text)) {
    if (Date.now() > deadline) throw new Error(`timed out, got: ${text}`);
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  reader.releaseLock();
  return text;
}

describe('WebListeners', () => {
  it('serves a Hono app on its own port with Node, leaving the global Response alone', async () => {
    const original = globalThis.Response;
    const app = new Hono().get('/ping', (c) => c.json({ ok: true }));
    running = new WebListeners(logger);
    running.add('test', 0, app);
    const { test: port } = await running.start('127.0.0.1');
    const res = await fetch(`http://127.0.0.1:${port}/ping`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(globalThis.Response).toBe(original);
  });

  it('keeps an SSE stream open past the request timeout and ends it on stop', async () => {
    const live = new LiveBus(logger);
    const hub = new SseHub({ live, logger, groupsOf: () => ['overview'], pingMs: 100, batchMs: 10 });
    const app = new Hono().get('/stream', (c) => hub.open(c, 'session-1', async () => true));
    running = new WebListeners(logger, { requestTimeoutMs: 300, headersTimeoutMs: 300 });
    running.add('test', 0, app, () => hub.closeAll());
    const { test: port } = await running.start('127.0.0.1');
    const res = await fetch(`http://127.0.0.1:${port}/stream`);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-cache, no-transform');
    const body = res.body;
    if (!body) throw new Error('no body');
    expect(await readUntil(body, /retry: 5000/)).toContain('retry: 5000\n\n');
    await new Promise((r) => setTimeout(r, 800));
    live.publish({ kind: 'audit', action: 'member.rank', allianceId: null });
    const later = await readUntil(body, /event: invalidate/);
    expect(later).toContain(': ping');
    expect(later).toContain('data: {"groups":["overview"]}');
    const started = Date.now();
    await running.stop();
    running = null;
    expect(Date.now() - started).toBeLessThan(1000);
    expect(hub.size()).toBe(0);
  });

  it('stops the start with a clear error when the port is busy', async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
    const port = (blocker.address() as { port: number }).port;
    try {
      const listeners = new WebListeners(logger);
      listeners.add('admin', port, new Hono());
      await expect(listeners.start('127.0.0.1')).rejects.toThrow(
        `web listener admin could not listen on ${port}`,
      );
    } finally {
      await new Promise((r) => blocker.close(r));
    }
  });

  it('keeps an idle connection longer than cloudflared does (90 s), with the headers timeout above it', async () => {
    running = new WebListeners(logger);
    running.add(
      'test',
      0,
      new Hono().get('/ping', (c) => c.text('ok')),
    );
    const { test: port } = await running.start('127.0.0.1');
    const res = await fetch(`http://127.0.0.1:${port}/ping`);
    await res.text();
    // What Node tells the client (cloudflared) about the idle time of the connection.
    expect(res.headers.get('keep-alive')).toBe('timeout=100');
    expect(KEEP_ALIVE_TIMEOUT_MS).toBe(100_000);
    expect(HEADERS_TIMEOUT_MS).toBe(10_000);
    expect(HEADERS_TIMEOUT_MS).toBeLessThanOrEqual(REQUEST_TIMEOUT_MS);
    // The idle connection does not hold the stop: close() ends idle connections at once.
    const started = Date.now();
    await running.stop();
    running = null;
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('refuses a headers timeout above the request timeout when it starts', async () => {
    const listeners = new WebListeners(logger, { requestTimeoutMs: 1_000, headersTimeoutMs: 2_000 });
    listeners.add('test', 0, new Hono());
    await expect(listeners.start('127.0.0.1')).rejects.toMatchObject({ code: 'ERR_OUT_OF_RANGE' });
  });

  it('refuses two listeners with the same name or port', () => {
    const listeners = new WebListeners(logger);
    listeners.add('admin', 8081, new Hono());
    expect(() => listeners.add('admin', 8082, new Hono())).toThrow(/registered twice/);
    expect(() => listeners.add('portal', 8081, new Hono())).toThrow(/already used/);
  });
});
