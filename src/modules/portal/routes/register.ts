import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { invalidHook } from '../../../core/web/errors.ts';
import { clientIp, rateLimit, RateLimiter } from '../../../core/web/security.ts';
import { registerBody, registerLookupBody } from '../api/schemas.ts';
import { openPortalSession, type PortalEnv } from '../auth/session.ts';
import type { PortalServices } from './services.ts';

/**
 * The registration routes of a person without Discord. Public: with a session the request is
 * the session's person's (a rejected person asks again), without one it makes a new identity and,
 * once the request is sent, opens the session.
 */
export function mountRegisterRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps, registration } = s;
  const perHour = deps.registrationsPerHour ?? 5;
  // The lookup route and the register route each count their own requests.
  const lookups = new RateLimiter(perHour, 3_600_000);
  const registers = new RateLimiter(perHour, 3_600_000);
  app.use('/api/portal/register/lookup', rateLimit(lookups, clientIp));
  app.use('/api/portal/register', rateLimit(registers, clientIp));

  app.get('/api/portal/register/alliances', async (c) =>
    c.json({ alliances: await registration.alliances() }),
  );

  app.post('/api/portal/register/lookup', zValidator('json', registerLookupBody, invalidHook), async (c) => {
    const body = c.req.valid('json');
    return c.json(
      await registration.lookup(
        c.var.portal?.who.person.id ?? null,
        Number(body.allianceId),
        body.fid,
        deps.now(),
      ),
    );
  });

  app.post('/api/portal/register', zValidator('json', registerBody, invalidHook), async (c) => {
    const body = c.req.valid('json');
    const now = deps.now();
    const session = c.var.portal;
    const result = await registration.register(
      session?.who.person.id ?? null,
      Number(body.allianceId),
      body.fid,
      body.choice,
      now,
    );
    if (result.created) {
      // Known limit: when this fails the request is already with the staff and the person has no session; asking
      // again finds the Player ID taken, and the staff has to help.
      await openPortalSession(deps.sessions, c, result.identityId, now);
    }
    return c.json({ allianceTag: result.allianceTag });
  });
}
