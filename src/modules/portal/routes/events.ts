import { zValidator } from '@hono/zod-validator';
import type { Context, Hono } from 'hono';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { occurrenceParam, rsvpBody } from '../api/schemas.ts';
import type { PortalEvents, RsvpResult } from '../api/types.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { occurrenceInScope, readPortalEvents } from '../read/events.ts';
import { portalStrings } from '../strings.ts';
import type { PortalServices } from './services.ts';

/** The events of the member and the answers, with the rules of RsvpService. */
export function mountEventRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  const requireEvents = () => {
    if (deps.events === null) throw new ApiError(404, 'not_found', portalStrings.moduleOff);
    return deps.events;
  };
  const scope = (c: Context<PortalEnv>) => {
    const { who } = requireApproved(c);
    const member = who.member;
    if (member === null) throw new ApiError(403, 'forbidden', portalStrings.onlyMembers);
    return { allianceId: member.allianceId, viewer: who.person.id };
  };

  app.get('/api/portal/events', async (c) => {
    const q = scope(c);
    requireEvents();
    return c.json({ events: await readPortalEvents(deps.db, q) } satisfies PortalEvents);
  });

  app.put(
    '/api/portal/occurrences/:id/rsvp',
    zValidator('param', occurrenceParam, invalidHook),
    zValidator('json', rsvpBody, invalidHook),
    async (c) => {
      const q = scope(c);
      const { rsvp } = requireEvents();
      const id = Number(c.req.valid('param').id);
      // Of the alliance of the person or of the state, open or not: RsvpService says when it is closed.
      if (!(await occurrenceInScope(deps.db, id, q.allianceId))) {
        throw new ApiError(404, 'not_found', portalStrings.eventNotFound);
      }
      // The silence does not stop an answer. The announcement on Discord is redrawn by answer().
      await rsvp.answer(q.viewer, id, c.req.valid('json').option, deps.now());
      const [after] = await readPortalEvents(deps.db, { ...q, occurrenceId: id });
      return c.json({ event: after ?? null } satisfies RsvpResult);
    },
  );
}
