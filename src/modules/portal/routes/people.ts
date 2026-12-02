import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { RateLimiter } from '../../../core/web/security.ts';
import { peopleQuery } from '../api/schemas.ts';
import type { PortalPeople } from '../api/types.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { searchPeople } from '../people.ts';
import { portalStrings } from '../strings.ts';
import { requireChat, type PortalServices } from './services.ts';

/** GET /api/portal/people: the people search of "Reported user" and Add user, with a limit of its own. */
export function mountPeopleRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  const searches = new RateLimiter(deps.peoplePerMinute ?? 30, 60_000, () => deps.now().getTime());
  app.get('/api/portal/people', zValidator('query', peopleQuery, invalidHook), async (c) => {
    const { who, token } = requireApproved(c);
    // The people search serves the tickets, which need the chat.
    const chat = requireChat(s);
    const taken = searches.take(token);
    if (!taken.ok) {
      throw new ApiError(429, 'rate_limited', portalStrings.slowDown, { retryAfter: taken.retryAfter });
    }
    const people = await searchPeople(
      {
        db: deps.db,
        gateway: deps.gateway,
        picks: s.picks,
        bridge: chat.bridge.repo,
        alliances: deps.alliances,
      },
      who,
      c.req.valid('query').q,
    );
    return c.json({ people } satisfies PortalPeople);
  });
}
