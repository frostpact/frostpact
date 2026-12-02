import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { mention, type IdentityId } from '../../../core/identity/types.ts';
import type { Actor } from '../../../core/permissions.ts';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { rateLimit, RateLimiter } from '../../../core/web/security.ts';
import { personOfMember } from '../../members/deps.ts';
import { membersStrings } from '../../members/strings.ts';
import {
  diplomatBody,
  discordUsersQuery,
  emptyBody,
  memberParam,
  membersQuery,
  rankBody,
  transferBody,
} from '../api/schemas.ts';
import type { DiscordUsersList } from '../api/types.ts';
import type { AdminEnv } from '../auth/session.ts';
import { MembersReader, memberStatuses } from '../read/members.ts';
import { memberInScope, viewScope } from '../scope.ts';
import { adminStrings } from '../strings.ts';
import { actionResult } from './result.ts';
import type { AdminServices } from './services.ts';

/** Users of the server a search gives at most. */
const SEARCH_RESULTS = 20;

/**
 * The members of the alliances in scope, one member's page, the actions of /member
 * through ManageService, and the search of the server's users for Add member.
 */
export function mountMembersRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  const reader = new MembersReader({ db: deps.db, identities: deps.identities, modules: deps.modules });
  const searches = new RateLimiter(30, 60_000);
  /** The member of an action: 404 when unknown, 403 out of the actor's scope; the service checks the rest. */
  const checkScope = async (actor: Actor, id: IdentityId) =>
    memberInScope(deps.members, actor, await deps.alliances.list(), id);

  app.get('/api/admin/members', zValidator('query', membersQuery, invalidHook), async (c) => {
    const { actor } = c.var.staff;
    const query = c.req.valid('query');
    const alliances = await deps.alliances.list();
    const requested = query.alliance === undefined ? undefined : Number(query.alliance);
    const scope = viewScope(actor, alliances, requested);
    return c.json(
      await reader.list(actor, scope, alliances, query, await s.directory.snapshot(), deps.now()),
    );
  });

  app.get('/api/admin/members/:id', zValidator('param', memberParam, invalidHook), async (c) => {
    const { actor } = c.var.staff;
    const alliances = await deps.alliances.list();
    const member = await memberInScope(deps.members, actor, alliances, c.req.valid('param').id);
    return c.json(await reader.detail(actor, member, alliances, await s.directory.snapshot(), deps.now()));
  });

  app.post(
    '/api/admin/members/:id/rank',
    zValidator('param', memberParam, invalidHook),
    zValidator('json', rankBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const { id } = c.req.valid('param');
      const { rank } = c.req.valid('json');
      const member = await checkScope(actor, id);
      await deps.manage.changeRank(actor, id, rank);
      return c.json(await actionResult(s, membersStrings.rankChanged(mention(personOfMember(member)), rank)));
    },
  );

  app.post(
    '/api/admin/members/:id/transfer',
    zValidator('param', memberParam, invalidHook),
    zValidator('json', transferBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const { id } = c.req.valid('param');
      const member = await checkScope(actor, id);
      // The panel names the destination by id, /member transfer by tag: the service takes the tag.
      const to = await deps.alliances.findById(Number(c.req.valid('json').allianceId));
      if (!to) throw new ApiError(404, 'not_found', adminStrings.allianceNotFound);
      const moved = await deps.manage.transfer(actor, id, to.tag);
      return c.json(
        await actionResult(s, membersStrings.transferred(mention(personOfMember(member)), moved.tag)),
      );
    },
  );

  app.post(
    '/api/admin/members/:id/remove',
    zValidator('param', memberParam, invalidHook),
    zValidator('json', emptyBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const { id } = c.req.valid('param');
      const member = await checkScope(actor, id);
      await deps.manage.removeFromAlliance(actor, id);
      return c.json(await actionResult(s, membersStrings.removed(mention(personOfMember(member)))));
    },
  );

  app.put(
    '/api/admin/members/:id/diplomat',
    zValidator('param', memberParam, invalidHook),
    zValidator('json', diplomatBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const { id } = c.req.valid('param');
      const { on } = c.req.valid('json');
      const member = await checkScope(actor, id);
      // The Diplomat role is a Discord role: a member without Discord (a portal member) cannot get it.
      if (member.discordUserId === null) throw new ApiError(422, 'invalid', adminStrings.noDiscord);
      const discordUserId = member.discordUserId;
      await deps.manage.setDiplomat(actor, discordUserId, on);
      // The role is read from Discord: that member alone is read again, so the lists show it at once.
      await s.directory.diplomatChanged(discordUserId, on);
      const who = mention(personOfMember(member));
      return c.json(
        await actionResult(s, on ? membersStrings.diplomatOn(who) : membersStrings.diplomatOff(who)),
      );
    },
  );

  app.get(
    '/api/admin/discord-users',
    rateLimit(searches, (c) => c.var.staff.token, adminStrings.tooManySearches),
    zValidator('query', discordUsersQuery, invalidHook),
    async (c) => {
      const found = (await s.directory.snapshot()).search(c.req.valid('query').q, SEARCH_RESULTS);
      const statuses = await memberStatuses(
        deps.db,
        found.map((u) => u.id),
      );
      const body: DiscordUsersList = {
        users: found.map((u) => ({
          id: u.id,
          discordName: u.displayName,
          username: u.username,
          memberStatus: statuses.get(u.id) ?? null,
        })),
      };
      return c.json(body);
    },
  );
}
