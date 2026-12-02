import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { clientIp, RateLimiter } from '../../../core/web/security.ts';
import { calendarResetBody } from '../api/schemas.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { CALENDAR_PER_MINUTE } from '../calendar/calendar.ts';
import { icsFileName } from '../calendar/ics.ts';
import { portalStrings } from '../strings.ts';
import type { PortalServices } from './services.ts';

/** Whether there is a calendar, and a new address (shown once). */
export function mountCalendarRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  // Without the events module there is no calendar to make, as the events route; /cal stays valid and empty.
  const requireEvents = () => {
    if (s.deps.events === null) throw new ApiError(404, 'not_found', portalStrings.moduleOff);
  };
  app.get('/api/portal/calendar', async (c) => {
    const { who } = requireApproved(c);
    requireEvents();
    return c.json(await s.calendar.status(who.person.id));
  });
  app.post('/api/portal/calendar/reset', zValidator('json', calendarResetBody, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    requireEvents();
    return c.json(await s.calendar.reset(who.person.id, c.req.valid('json').language, s.deps.now()));
  });
}

/**
 * GET /cal/{token}.ics: outside /api, no session (a calendar app has no cookie), a limit per IP, a private cache.
 * The token never reaches a log: requestLog writes the route (/cal/:file), not the path.
 */
export function mountCalendarFeed(app: Hono<PortalEnv>, s: PortalServices): void {
  const perIp = new RateLimiter(s.deps.calendarPerMinute ?? CALENDAR_PER_MINUTE, 60_000);
  app.get('/cal/:file', async (c) => {
    const taken = perIp.take(clientIp(c));
    if (!taken.ok) return c.text('Too many requests', 429, { 'Retry-After': String(taken.retryAfter) });
    if (!s.deps.ready()) return c.text('Starting', 503);
    const token = /^(.+)\.ics$/.exec(c.req.param('file'))?.[1] ?? '';
    const body = await s.calendar.feed(token, s.deps.now());
    if (body === null) return c.text('Not found', 404);
    return c.body(body, 200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Cache-Control': 'private, max-age=300',
      'Content-Disposition': `inline; filename="${icsFileName(s.deps.brand)}"`,
    });
  });
}
