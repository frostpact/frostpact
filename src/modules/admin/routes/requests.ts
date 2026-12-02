import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { mention } from '../../../core/identity/types.ts';
import { invalidHook } from '../../../core/web/errors.ts';
import { personOfMember } from '../../members/deps.ts';
import { membersStrings } from '../../members/strings.ts';
import { memberParam, rankBody, rejectBody, requestsQuery } from '../api/schemas.ts';
import type { AdminEnv } from '../auth/session.ts';
import { RequestsReader } from '../read/requests.ts';
import { memberInScope, viewScope } from '../scope.ts';
import { actionResult } from './result.ts';
import type { AdminServices } from './services.ts';

/**
 * The pending requests of the alliances in scope, and Approve and Reject through
 * ReviewService, the service of the review card: the card in #{tag}-staff closes as from its buttons.
 */
export function mountRequestsRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  const reader = new RequestsReader({ db: deps.db, identities: deps.identities });

  app.get('/api/admin/requests', zValidator('query', requestsQuery, invalidHook), async (c) => {
    const { actor } = c.var.staff;
    const { alliance } = c.req.valid('query');
    const alliances = await deps.alliances.list();
    const scope = viewScope(actor, alliances, alliance === undefined ? undefined : Number(alliance));
    return c.json(await reader.read(actor, scope, alliances, await s.directory.snapshot(), deps.now()));
  });

  app.post(
    '/api/admin/requests/:id/approve',
    zValidator('param', memberParam, invalidHook),
    zValidator('json', rankBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const { id } = c.req.valid('param');
      const { rank } = c.req.valid('json');
      const member = await memberInScope(deps.members, actor, await deps.alliances.list(), id);
      const done = await deps.review.approve(actor, id, rank, deps.now());
      const who = mention(personOfMember(member));
      return c.json(await actionResult(s, membersStrings.approved(who, done.allianceTag, rank), done.notes));
    },
  );

  app.post(
    '/api/admin/requests/:id/reject',
    zValidator('param', memberParam, invalidHook),
    zValidator('json', rejectBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const { id } = c.req.valid('param');
      await memberInScope(deps.members, actor, await deps.alliances.list(), id);
      const done = await deps.review.reject(actor, id, c.req.valid('json').reason, deps.now());
      // `who` read by the service before the rejection deleted the accounts (the nickname of a portal member).
      return c.json(await actionResult(s, membersStrings.rejected(done.who), done.notes));
    },
  );
}
