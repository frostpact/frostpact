import { Hono } from 'hono';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { apiErrorHandler } from '../../../src/core/web/errors.ts';
import {
  PUBLIC_API,
  requirePortalPerson,
  requireUnlessPublic,
  type PortalEnv,
} from '../../../src/modules/portal/auth/session.ts';

const SIGNED_OUT = { error: { code: 'signed_out', message: 'Your session has ended. Sign in again.' } };

/** An app of the portal without portalSession: the person of a request is undefined, not null. */
function withoutSession() {
  const app = new Hono<PortalEnv>();
  app.onError(apiErrorHandler(pino({ level: 'silent' }), { permissionMessages: [], plain: (t) => t }));
  app.use('/api/portal/*', requireUnlessPublic());
  app.get('/api/portal/me', (c) => {
    requirePortalPerson(c);
    return c.json({ ok: true });
  });
  app.get('/api/portal/link', (c) => {
    requirePortalPerson(c);
    return c.json({ ok: true });
  });
  return app;
}

describe('the routes of the portal without a session', () => {
  it('are the registration and the personal link, nothing that only starts like them', () => {
    for (const path of ['/api/portal/register', '/api/portal/register/lookup', '/api/portal/link'])
      expect(PUBLIC_API.test(path), path).toBe(true);
    for (const path of ['/api/portal/registerX', '/api/portal/link/x', '/api/portal/linkx', '/api/portal/me'])
      expect(PUBLIC_API.test(path), path).toBe(false);
  });
});

describe('the guards of the person', () => {
  it('answer 401 signed_out when the session middleware never ran', async () => {
    const res = await withoutSession().request('/api/portal/me');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(SIGNED_OUT);
  });

  it('let requirePortalPerson refuse it on a public route too', async () => {
    const res = await withoutSession().request('/api/portal/link');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(SIGNED_OUT);
  });
});
