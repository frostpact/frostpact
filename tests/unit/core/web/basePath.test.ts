import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { basePathOf, locationUnder, pathUnder } from '../../../../src/core/web/basePath.ts';

describe('the path of a public address', () => {
  it('is empty for an origin and the path otherwise', () => {
    expect(basePathOf('https://admin.example.org')).toBe('');
    expect(basePathOf('https://example.org/s/abc')).toBe('/s/abc');
    expect(basePathOf('http://localhost:8181/panel')).toBe('/panel');
  });
});

function served(base: string) {
  const app = new Hono({ getPath: pathUnder(base) });
  app.get('/', (c) => c.text('root'));
  app.get('/admin/x', (c) => c.text(`x:${c.req.query('y') ?? ''}`));
  app.get('/admin', (c) => c.text('admin'));
  return app;
}

describe('a Hono app under a base path', () => {
  it('leaves the path as it is without a base', async () => {
    const app = served('');
    expect(await (await app.request('/admin/x')).text()).toBe('x:');
    expect(await (await app.request('/')).text()).toBe('root');
  });

  it('sees the path without the base', async () => {
    const app = served('/s/abc');
    expect(await (await app.request('/s/abc')).text()).toBe('root');
    expect(await (await app.request('/s/abc/')).text()).toBe('root');
    expect(await (await app.request('/s/abc/admin/x?y=1')).text()).toBe('x:1');
  });

  it('answers 404 outside the base', async () => {
    const app = served('/s/abc');
    for (const path of ['/s/abcd/admin', '/admin/x', '/admin', '/s/ab']) {
      expect((await app.request(path)).status, path).toBe(404);
    }
  });

  it('answers a HEAD under the base and 404 outside it', async () => {
    const app = served('/s/abc');
    expect((await app.request('/s/abc/admin', { method: 'HEAD' })).status).toBe(200);
    expect((await app.request('/admin', { method: 'HEAD' })).status).toBe(404);
  });

  it('does not take an encoded slash for the end of the base, and decodes an encoded letter', async () => {
    const app = served('/s/abc');
    expect((await app.request('/s/abc%2Fadmin/x')).status).toBe(404);
    const res = await app.request('/s/ab%63/admin/x?y=2');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('x:2');
  });
});

describe('the redirects under a base path', () => {
  function redirecting(base: string) {
    const app = new Hono();
    app.use(locationUnder(base));
    app.get('/a', (c) => c.redirect('/admin/'));
    app.get('/b', (c) => c.redirect('https://discord.com/x'));
    app.get('/c', (c) => c.redirect('//evil.example.org'));
    app.get('/d', (c) => c.redirect('/admin/login?error=denied&returnTo=%2Fadmin'));
    app.get('/e', (c) => c.redirect('/\\evil.example'));
    return app;
  }

  it('puts the base in front of a path of the app only', async () => {
    const app = redirecting('/s/abc');
    expect((await app.request('/a')).headers.get('Location')).toBe('/s/abc/admin/');
    expect((await app.request('/b')).headers.get('Location')).toBe('https://discord.com/x');
    expect((await app.request('/c')).headers.get('Location')).toBe('//evil.example.org');
  });

  it('keeps the query, and prefixes a path that starts with a backslash', async () => {
    const app = redirecting('/s/abc');
    expect((await app.request('/d')).headers.get('Location')).toBe(
      '/s/abc/admin/login?error=denied&returnTo=%2Fadmin',
    );
    expect((await app.request('/e')).headers.get('Location')).toBe('/s/abc/\\evil.example');
  });

  it('touches nothing without a base', async () => {
    const app = redirecting('');
    expect((await app.request('/a')).headers.get('Location')).toBe('/admin/');
  });
});
