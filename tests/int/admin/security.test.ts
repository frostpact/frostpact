import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, ORIGIN } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/** adminEnv with a probe change under /api/admin: the panel had no change of its own there. */
async function withProbe() {
  const e = await adminEnv(db);
  e.app.post('/api/admin/probe', async (c) => c.json({ got: await c.req.json() }));
  return e;
}
const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

describe('admin CSRF and limits', () => {
  it('lets a change through with the panel headers', async () => {
    const e = await withProbe();
    const res = await e.send('POST', '/api/admin/probe', await e.signIn('dax'), { a: 1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ got: { a: 1 } });
  });

  it('refuses a change without X-Admin, with another Origin or without Origin', async () => {
    const e = await withProbe();
    const cookie = await e.signIn('dax');
    const headers = (extra: Record<string, string>) => ({
      'Content-Type': 'application/json',
      cookie,
      ...extra,
    });
    const refused: Record<string, string>[] = [
      { Origin: ORIGIN },
      { 'X-Admin': '1', Origin: 'https://evil.example' },
      { 'X-Admin': '1' },
    ];
    for (const h of refused) {
      const res = await e.app.request('/api/admin/probe', {
        method: 'POST',
        body: '{}',
        headers: headers(h),
      });
      expect(res.status).toBe(403);
      expect(await code(res)).toBe('csrf');
    }
  });

  it('answers 415 to a body that is not JSON and 413 over 64 KB', async () => {
    const e = await withProbe();
    const cookie = await e.signIn('dax');
    const form = await e.app.request('/api/admin/probe', {
      method: 'POST',
      body: 'a=1',
      headers: { 'Content-Type': 'text/plain', 'X-Admin': '1', Origin: ORIGIN, cookie },
    });
    expect(form.status).toBe(415);
    expect(await code(form)).toBe('unsupported');
    const big = await e.send('POST', '/api/admin/probe', cookie, { x: 'y'.repeat(65 * 1024) });
    expect(big.status).toBe(413);
    expect(await code(big)).toBe('too_large');
  });

  it('allows 60 changes a minute per session, then 429 with Retry-After', async () => {
    const e = await withProbe();
    const cookie = await e.signIn('dax');
    for (let i = 0; i < 60; i++) expect((await e.send('POST', '/api/admin/probe', cookie)).status).toBe(200);
    const res = await e.send('POST', '/api/admin/probe', cookie);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(await code(res)).toBe('rate_limited');
    expect((await e.send('POST', '/api/admin/probe', await e.signIn('vik'))).status).toBe(200);
    expect((await e.get('/api/admin/me', cookie)).status).toBe(200);
  });

  it('counts the single marks of attendance in a bucket of their own, with its own limit', async () => {
    const e = await adminEnv(db, { marksPerMinute: 70 });
    e.app.post('/api/admin/probe', async (c) => c.json({ ok: true }));
    const cookie = await e.signIn('dax');
    const mark = () =>
      e.send('PUT', `/api/admin/occurrences/999/attendance/${testIdentity('300000000000000001')}`, cookie, {
        present: true,
      });
    // 70 marks in the minute (an unknown occurrence: 404 after the limit counted it), and the 60 changes still free.
    for (let i = 0; i < 70; i++) expect((await mark()).status).toBe(404);
    for (let i = 0; i < 60; i++) expect((await e.send('POST', '/api/admin/probe', cookie)).status).toBe(200);
    expect((await e.send('POST', '/api/admin/probe', cookie)).status).toBe(429);
    const over = await mark();
    expect(over.status).toBe(429);
    expect(Number(over.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(await code(over)).toBe('rate_limited');
    // Mark from answers is one change among the others.
    const fromAnswers = await e.send('POST', '/api/admin/occurrences/999/attendance/from-answers', cookie);
    expect(fromAnswers.status).toBe(429);
  });

  it('serves the web build with the security headers and sends / to the staff area', async () => {
    const root = mkdtempSync(join(tmpdir(), 'test-dist-'));
    mkdirSync(join(root, 'assets'));
    writeFileSync(join(root, 'admin.html'), '<!doctype html><title>Test Admin</title>');
    const e = await adminEnv(db, { webRoot: root });
    const home = await e.app.request('/');
    expect(home.status).toBe(302);
    expect(home.headers.get('Location')).toBe('/admin/');
    const page = await e.app.request('/admin/members/123');
    expect(page.status).toBe(200);
    expect(page.headers.get('Content-Security-Policy')).toContain("default-src 'self'");
    expect(page.headers.get('X-Frame-Options')).toBe('DENY');
    // no-transform: Cloudflare does not inject its Web Analytics script, which the CSP would block.
    expect(page.headers.get('Cache-Control')).toBe('no-cache, no-transform');
    const api = await e.app.request('/api/admin/me');
    expect(api.headers.get('Cache-Control')).toBe('no-store');
    expect((await e.app.request('/api/unknown')).status).toBe(404);
  });

  it('compresses the hashed files of the build, never the HTML, theme-init.js or the favicon', async () => {
    const root = mkdtempSync(join(tmpdir(), 'test-dist-'));
    mkdirSync(join(root, 'assets'));
    const big = (line: string) => line.repeat(200);
    writeFileSync(join(root, 'admin.html'), `<!doctype html><title>Test Admin</title>${big('<p>x</p>')}`);
    writeFileSync(join(root, 'theme-init.js'), big('void 0;\n'));
    writeFileSync(join(root, 'favicon.svg'), `<svg xmlns="http://www.w3.org/2000/svg">${big('<g/>')}</svg>`);
    writeFileSync(join(root, 'assets', 'admin-abc123.js'), big('console.log(1);\n'));
    writeFileSync(join(root, 'assets', 'admin-abc123.css'), big('a{color:red}\n'));
    const e = await adminEnv(db, { webRoot: root });
    const fetch = (path: string) => e.app.request(path, { headers: { 'Accept-Encoding': 'gzip, br' } });
    for (const path of ['/assets/admin-abc123.js', '/assets/admin-abc123.css']) {
      const res = await fetch(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('Content-Encoding'), path).toBe('gzip');
      expect(res.headers.get('Cache-Control'), path).toBe('public, max-age=31536000, immutable');
    }
    // no-transform: Cloudflare does not inject its Web Analytics script into the HTML, which the CSP would block.
    for (const path of ['/admin/members', '/theme-init.js', '/favicon.svg']) {
      const res = await fetch(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('Content-Encoding'), path).toBeNull();
      expect(res.headers.get('Cache-Control'), path).toBe('no-cache, no-transform');
    }
  });
});
