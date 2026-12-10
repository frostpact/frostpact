import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { ADMIN_SESSION_COOKIE } from '../../../src/core/web/cookies.ts';
import { TestLogin } from '../../e2e/testLogin.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, setCookie } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const PANEL = 'http://localhost:8181/s/panel';

/** A web build of two files, as Vite writes them: the entry page with the default <base>, and a script. */
function webRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'test-web-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'assets'));
  writeFileSync(
    join(root, 'admin.html'),
    '<!doctype html><html><head><base href="/" /><title>Frostpact Admin</title></head><body></body></html>',
  );
  writeFileSync(join(root, 'assets', 'app.js'), 'console.log(1);');
  return root;
}

async function underPath() {
  return adminEnv(db, { publicUrl: PANEL, webRoot: webRoot(), loginMethods: [new TestLogin()] });
}

describe('the panel under a path of its public address', () => {
  it('serves the pages and the files under the path, with the <base> of the path', async () => {
    const e = await underPath();
    const page = await e.app.request('/s/panel/admin/members');
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('<base href="/s/panel/" />');
    expect(html.match(/<base /g)).toHaveLength(1);
    expect((await e.app.request('/s/panel/assets/app.js')).status).toBe(200);
  });

  it('redirects the root of the path to the staff area under the path', async () => {
    const e = await underPath();
    const res = await e.app.request('/s/panel/');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/s/panel/admin/');
  });

  it('answers 404 outside the path', async () => {
    const e = await underPath();
    for (const path of ['/admin/members', '/api/admin/me', '/s/panelx/admin']) {
      expect((await e.app.request(path)).status, path).toBe(404);
    }
  });

  it('answers 401 signed_out to the API without a session', async () => {
    const e = await underPath();
    const res = await e.app.request('/s/panel/api/admin/me');
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: 'signed_out' } });
  });

  it('signs in and goes back to the deep link under the path', async () => {
    const e = await underPath();
    const res = await e.app.request('/s/panel/auth/test/login?as=dax&returnTo=/admin/members');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/s/panel/admin/members');
    const cookie = (setCookie(res, ADMIN_SESSION_COOKIE) ?? '').split(';')[0] ?? '';
    expect(cookie).toMatch(new RegExp(`^${ADMIN_SESSION_COOKIE}=`));
    expect((await e.get('/s/panel/api/admin/me', cookie)).status).toBe(200);
  });

  it('checks the CSRF Origin against the origin of the address, not the path', async () => {
    const e = await underPath();
    const cookie = await e.signIn('dax');
    const logout = (origin: string) =>
      e.app.request('/s/panel/auth/logout', {
        method: 'POST',
        body: '{}',
        headers: { 'Content-Type': 'application/json', 'X-Admin': '1', Origin: origin, cookie },
      });
    expect((await logout('http://localhost:8181')).status).toBe(204);
    for (const origin of [PANEL, 'https://evil.example']) {
      const res = await logout(origin);
      expect(res.status, origin).toBe(403);
      expect(await res.json()).toMatchObject({ error: { code: 'csrf' } });
    }
  });
});
