import { zValidator } from '@hono/zod-validator';
import type { Hono, MiddlewareHandler } from 'hono';
import { invalidHook } from '../../../core/web/errors.ts';
import { addTicketUserBody, closeTicketBody, openTicketBody, ticketParam } from '../api/schemas.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { requireTickets, type PortalServices } from './services.ts';

/**
 * The list of the tickets of the person and the page of one ticket; a ticket opened from the
 * portal, closed with a reason, taken (Claim), one more person added.
 */
export function mountTicketRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  // Without the tickets module (or the bridge) every route is the same 404, before any validation.
  const ticketsOnly: MiddlewareHandler<PortalEnv> = async (_c, next) => {
    requireTickets(s);
    await next();
  };
  app.use('/api/portal/tickets', ticketsOnly);
  app.use('/api/portal/tickets/*', ticketsOnly);

  app.get('/api/portal/tickets', async (c) => {
    const { who } = requireApproved(c);
    return c.json(await requireTickets(s).list(who));
  });

  app.get('/api/portal/tickets/:id', zValidator('param', ticketParam, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    return c.json(await requireTickets(s).get(who, Number(c.req.valid('param').id)));
  });

  app.post('/api/portal/tickets', zValidator('json', openTicketBody, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    return c.json(await requireTickets(s).open(who, c.req.valid('json')), 201);
  });

  app.post(
    '/api/portal/tickets/:id/close',
    zValidator('param', ticketParam, invalidHook),
    zValidator('json', closeTicketBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      await requireTickets(s).close(who, Number(c.req.valid('param').id), c.req.valid('json').reason);
      return c.body(null, 204);
    },
  );

  app.post('/api/portal/tickets/:id/claim', zValidator('param', ticketParam, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    await requireTickets(s).claim(who, Number(c.req.valid('param').id));
    return c.body(null, 204);
  });

  app.post(
    '/api/portal/tickets/:id/add-user',
    zValidator('param', ticketParam, invalidHook),
    zValidator('json', addTicketUserBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      await requireTickets(s).addUser(who, Number(c.req.valid('param').id), c.req.valid('json').person);
      return c.body(null, 204);
    },
  );
}
