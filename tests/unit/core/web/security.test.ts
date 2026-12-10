import { Hono } from 'hono';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { apiErrorHandler } from '../../../../src/core/web/errors.ts';
import {
  csrfGuard,
  jsonBodyOnly,
  noStore,
  rateLimit,
  RateLimiter,
  securityHeaders,
} from '../../../../src/core/web/security.ts';

const ORIGIN = 'https://admin.example.org';
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; " +
  "connect-src 'self'; manifest-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'self'; " +
  "form-action 'self'; frame-ancestors 'none'";

type ErrorJson = { error: { code: string; message: string } };
const json = async (res: Response) => (await res.json()) as ErrorJson;

function app() {
  const a = new Hono();
  a.onError(apiErrorHandler(pino({ level: 'silent' }), { permissionMessages: [], plain: (t) => t }));
  a.use(securityHeaders());
  a.use('/api/*', noStore(), csrfGuard(ORIGIN), ...jsonBodyOnly());
  a.get('/api/x', (c) => c.json({ ok: true }));
  a.post('/api/x', async (c) => c.json(await c.req.json()));
  a.get('/api/own', (c) => c.body('x', 200, { 'Cache-Control': 'no-cache, no-transform' }));
  return a;
}
const post = (body: string, headers: Record<string, string> = {}) =>
  app().request('/api/x', {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/json', 'X-Admin': '1', Origin: ORIGIN, ...headers },
  });

describe('securityHeaders and noStore', () => {
  it('sends the CSP and the other headers on every answer', async () => {
    const res = await app().request('/api/x');
    expect(res.headers.get('Content-Security-Policy')).toBe(CSP);
    expect(
      Object.fromEntries(
        ['X-Frame-Options', 'Referrer-Policy', 'X-Content-Type-Options'].map((h) => [h, res.headers.get(h)]),
      ),
    ).toEqual({
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    expect(res.headers.get('Strict-Transport-Security')).toBe('max-age=31536000');
    expect(res.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(res.headers.get('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=()');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('keeps the Cache-Control a route set itself', async () => {
    expect((await app().request('/api/own')).headers.get('Cache-Control')).toBe('no-cache, no-transform');
  });
});

describe('securityHeaders with a worker', () => {
  it('opens worker-src to the given sources and leaves the rest of the policy as it is', async () => {
    const a = new Hono();
    a.use(securityHeaders({ workerSrc: ["'self'"] }));
    a.get('/x', (c) => c.text('x'));
    const csp = (await a.request('/x')).headers.get('Content-Security-Policy');
    expect(csp).toBe(CSP.replace("worker-src 'none'", "worker-src 'self'"));
  });
});

describe('securityHeaders with image sources', () => {
  it('adds the sources to img-src only when asked (the portal asks for blob:)', async () => {
    const a = new Hono();
    a.use(securityHeaders({ imgSrc: ['blob:'] }));
    a.get('/x', (c) => c.text('x'));
    const csp = (await a.request('/x')).headers.get('Content-Security-Policy');
    expect(csp).toBe(CSP.replace("img-src 'self' data:", "img-src 'self' data: blob:"));
    const plain = new Hono();
    plain.use(securityHeaders());
    plain.get('/x', (c) => c.text('x'));
    expect((await plain.request('/x')).headers.get('Content-Security-Policy')).toBe(CSP);
  });
});

describe('csrfGuard with another header', () => {
  it('checks the header it is given (the portal uses X-Portal)', async () => {
    const a = new Hono();
    a.onError(apiErrorHandler(pino({ level: 'silent' }), { permissionMessages: [], plain: (t) => t }));
    a.use('/api/*', csrfGuard(ORIGIN, 'X-Portal'));
    a.post('/api/x', (c) => c.json({ ok: true }));
    const send = (headers: Record<string, string>) =>
      a.request('/api/x', { method: 'POST', headers: { Origin: ORIGIN, ...headers } });
    expect((await send({ 'X-Portal': '1' })).status).toBe(200);
    expect((await send({ 'X-Admin': '1' })).status).toBe(403);
  });
});

describe('csrfGuard and jsonBodyOnly', () => {
  it('lets a change through with the header, the exact Origin and a JSON body', async () => {
    const res = await post('{"a":1}');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ a: 1 });
  });

  it('refuses a change without X-Admin, with another Origin or without Origin', async () => {
    const bad: Record<string, string>[] = [
      { 'X-Admin': '' },
      { Origin: 'https://evil.example' },
      { Origin: '' },
    ];
    for (const headers of bad) {
      const res = await post('{}', headers);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        error: { code: 'csrf', message: 'This request was refused. Reload the page and try again.' },
      });
    }
    expect((await post('{}', { Origin: `${ORIGIN}/` })).status).toBe(403);
  });

  it('lets reads through without the header', async () => {
    expect((await app().request('/api/x')).status).toBe(200);
  });

  it('answers 415 to a body that is not JSON and 413 over 64 KB', async () => {
    const form = await post('a=1', { 'Content-Type': 'application/x-www-form-urlencoded' });
    expect(form.status).toBe(415);
    expect((await json(form)).error.code).toBe('unsupported');
    const big = await post(JSON.stringify({ x: 'y'.repeat(70 * 1024) }));
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: { code: 'too_large', message: 'This request is too large.' } });
  });
});

describe('RateLimiter', () => {
  it('allows `limit` hits per window and says how long to wait', () => {
    let now = 0;
    const limiter = new RateLimiter(2, 60_000, () => now);
    expect(limiter.take('a')).toEqual({ ok: true });
    now = 10_000;
    expect(limiter.take('a')).toEqual({ ok: true });
    expect(limiter.take('a')).toEqual({ ok: false, retryAfter: 50 });
    expect(limiter.take('b')).toEqual({ ok: true });
    now = 60_001;
    expect(limiter.take('a')).toEqual({ ok: true });
  });

  it('answers 429 rate_limited with Retry-After', async () => {
    const a = new Hono();
    a.onError(apiErrorHandler(pino({ level: 'silent' }), { permissionMessages: [], plain: (t) => t }));
    a.use(rateLimit(new RateLimiter(1, 60_000), () => 'k'));
    a.get('/', (c) => c.text('ok'));
    expect((await a.request('/')).status).toBe(200);
    const res = await a.request('/');
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    expect((await json(res)).error).toEqual({
      code: 'rate_limited',
      message: 'Too many changes in a short time. Wait a minute and try again.',
    });
  });
});
