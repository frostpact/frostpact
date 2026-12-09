import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpServer, MAX_BODY_BYTES, type HttpHandler } from '../../../src/core/http.ts';
import type { Logger } from '../../../src/core/logger.ts';

function fakeLogger() {
  return { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
}

const servers: HttpServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.stop()));
});

async function serve(setup: (s: HttpServer) => void) {
  const log = fakeLogger();
  const server = new HttpServer(log as unknown as Logger);
  setup(server);
  servers.push(server);
  const port = await server.start(0, '127.0.0.1');
  return { log, port, url: (path: string) => `http://127.0.0.1:${port}${path}` };
}

const ok: HttpHandler = async () => ({ status: 200 });

describe('HttpServer', () => {
  it('passes body and headers to the route and sends its answer', async () => {
    const seen: { body: string; type: string | undefined }[] = [];
    const { url } = await serve((s) =>
      s.route('POST', '/hook', async (req) => {
        seen.push({ body: req.body.toString('utf8'), type: req.headers['content-type'] });
        return { status: 201, body: 'made' };
      }),
    );
    const res = await fetch(url('/hook?ignored=1'), {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    });
    expect(res.status).toBe(201);
    expect(await res.text()).toBe('made');
    expect(seen).toEqual([{ body: 'hello', type: 'text/plain' }]);
  });

  it('answers 404 to an unknown path and 405 to a wrong method', async () => {
    const handler = vi.fn(ok);
    const { url } = await serve((s) => s.route('POST', '/hook', handler));
    expect((await fetch(url('/nope'), { method: 'POST' })).status).toBe(404);
    expect((await fetch(url('/hook'))).status).toBe(405);
    expect(handler).not.toHaveBeenCalled();
  });

  it('refuses a body over the limit without calling the route', async () => {
    const handler = vi.fn(ok);
    const { url } = await serve((s) => s.route('POST', '/hook', handler));
    const res = await fetch(url('/hook'), { method: 'POST', body: 'x'.repeat(MAX_BODY_BYTES + 1) });
    expect(res.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
  });

  it('accepts a body exactly at the limit', async () => {
    const { url } = await serve((s) => s.route('POST', '/hook', ok));
    const res = await fetch(url('/hook'), { method: 'POST', body: 'x'.repeat(MAX_BODY_BYTES) });
    expect(res.status).toBe(200);
  });

  it('answers 500 and logs the error, never the body, when the route throws', async () => {
    const { url, log } = await serve((s) =>
      s.route('POST', '/hook', async () => {
        throw new Error('boom');
      }),
    );
    const res = await fetch(url('/hook'), { method: 'POST', body: 'secret-body' });
    expect(res.status).toBe(500);
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('secret-body');
  });

  it('logs one debug line per request with method, path, status and duration only', async () => {
    const { url, log } = await serve((s) => s.route('POST', '/hook', ok));
    await fetch(url('/hook?token=abc'), { method: 'POST', body: 'secret-body' });
    expect(log.debug).toHaveBeenCalledTimes(1);
    const [fields, message] = log.debug.mock.calls[0] as [Record<string, unknown>, string];
    expect(Object.keys(fields).sort()).toEqual(['method', 'ms', 'path', 'status']);
    expect(fields).toMatchObject({ method: 'POST', path: '/hook', status: 200 });
    expect(message).toBe('http request');
  });

  it('knows whether it has routes and refuses the same route twice', () => {
    const server = new HttpServer(fakeLogger() as unknown as Logger);
    expect(server.hasRoutes()).toBe(false);
    server.route('POST', '/hook', ok);
    expect(server.hasRoutes()).toBe(true);
    expect(() => server.route('POST', '/hook', ok)).toThrow(/twice/);
  });

  it('stops listening on stop', async () => {
    const server = new HttpServer(fakeLogger() as unknown as Logger);
    server.route('POST', '/hook', ok);
    const port = await server.start(0, '127.0.0.1');
    await server.stop();
    await expect(fetch(`http://127.0.0.1:${port}/hook`, { method: 'POST' })).rejects.toThrow();
  });

  it('rejects start when the port is taken', async () => {
    const { port } = await serve((s) => s.route('POST', '/hook', ok));
    const second = new HttpServer(fakeLogger() as unknown as Logger);
    second.route('POST', '/hook', ok);
    await expect(second.start(port, '127.0.0.1')).rejects.toThrow(/EADDRINUSE/);
  });

  it('sends the content type of the route, plain text otherwise', async () => {
    const { url } = await serve((s) => {
      s.route('GET', '/json', async () => ({
        status: 200,
        body: '{}',
        contentType: 'application/json; charset=utf-8',
      }));
      s.route('GET', '/text', async () => ({ status: 200, body: 'hi' }));
    });
    expect((await fetch(url('/json'))).headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect((await fetch(url('/text'))).headers.get('content-type')).toBe('text/plain; charset=utf-8');
  });
});
