import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { UserFacingError } from '../../../core/errors.ts';
import { mention } from '../../../core/identity/types.ts';
import { canActOnMember, canSilence } from '../../../core/permissions.ts';
import { coreStrings } from '../../../core/strings.ts';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { personOfMember } from '../../members/deps.ts';
import { portalStrings } from '../../portal/strings.ts';
import { silenceBody } from '../../portal/api/schemas.ts';
import { discordLinkBody, emptyBody, memberParam } from '../api/schemas.ts';
import type { MemberPortal, PortalLinkResult } from '../api/types.ts';
import type { AdminEnv } from '../auth/session.ts';
import type { AdminPortal } from '../deps.ts';
import { memberInScope } from '../scope.ts';
import { adminStrings } from '../strings.ts';
import { actionResult } from './result.ts';
import type { AdminServices } from './services.ts';

/**
 * A personal link for a member, their portal (devices, last use, live link), the
 * link to a Discord account and the sign-out on every device. The routes are 404 while the portal module is off.
 */
export function mountPortalRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  const portal = (): AdminPortal => {
    if (deps.portal === null) throw new ApiError(404, 'not_found', adminStrings.moduleOff);
    return deps.portal;
  };

  app.post(
    '/api/admin/members/:id/portal-link',
    zValidator('param', memberParam, invalidHook),
    zValidator('json', emptyBody, invalidHook),
    async (c) => {
      const services = portal();
      const { actor } = c.var.staff;
      const member = await memberInScope(
        deps.members,
        actor,
        await deps.alliances.list(),
        c.req.valid('param').id,
      );
      if (!canActOnMember(actor, member)) throw new UserFacingError(coreStrings.noPermission);
      if (member.status !== 'approved' && member.status !== 'pending') {
        throw new UserFacingError(adminStrings.noPortalLink);
      }
      const link = await services.links.create(actor, personOfMember(member), member.allianceId, deps.now());
      const body: PortalLinkResult = { url: link.url, expiresAt: link.expiresAt.toISOString() };
      return c.json(body);
    },
  );

  app.get('/api/admin/members/:id/portal', zValidator('param', memberParam, invalidHook), async (c) => {
    const services = portal();
    const { actor } = c.var.staff;
    const member = await memberInScope(
      deps.members,
      actor,
      await deps.alliances.list(),
      c.req.valid('param').id,
    );
    const [sessions, link, silence] = await Promise.all([
      services.sessions.listSubject('portal', 'portal_member', member.identityId),
      services.loginLinks.live(member.identityId, deps.now()),
      services.silences.current(member.identityId, deps.now()),
    ]);
    const body: MemberPortal = {
      hasDiscord: member.discordUserId !== null,
      // Most recently used first.
      devices: sessions.map((x) => ({
        device: x.device ?? portalStrings.noDevice,
        createdAt: x.createdAt.toISOString(),
        lastSeenAt: x.lastSeenAt.toISOString(),
      })),
      lastSeenAt: sessions[0]?.lastSeenAt.toISOString() ?? null,
      link: link ? { expiresAt: link.expiresAt.toISOString() } : null,
      canLink: canActOnMember(actor, member),
      silence: silence ? { until: silence.until.toISOString(), reason: silence.reason } : null,
      // The silence is for who has no Discord; the others get a timeout on Discord.
      canSilence: member.discordUserId === null && canSilence(actor, member),
    };
    return c.json(body);
  });

  app.put(
    '/api/admin/members/:id/silence',
    zValidator('param', memberParam, invalidHook),
    zValidator('json', silenceBody, invalidHook),
    async (c) => {
      const services = portal();
      const { actor } = c.var.staff;
      const { id } = c.req.valid('param');
      await memberInScope(deps.members, actor, await deps.alliances.list(), id);
      const { minutes, reason } = c.req.valid('json');
      const { until } = await services.silences.set(actor, id, minutes, reason, deps.now());
      return c.json(await actionResult(s, until ? adminStrings.silenced(until) : adminStrings.silenceLifted));
    },
  );

  app.put(
    '/api/admin/members/:id/discord',
    zValidator('param', memberParam, invalidHook),
    zValidator('json', discordLinkBody, invalidHook),
    async (c) => {
      const services = portal();
      const { actor } = c.var.staff;
      const { id } = c.req.valid('param');
      const member = await memberInScope(deps.members, actor, await deps.alliances.list(), id);
      // The staff recognise an approved member; a request still waiting is decided on its card first.
      if (member.status !== 'approved') throw new UserFacingError(portalStrings.onlyMembers);
      const notes = await services.discord.link(actor, id, c.req.valid('json').userId);
      return c.json(await actionResult(s, adminStrings.discordLinked, notes));
    },
  );

  app.delete(
    '/api/admin/members/:id/portal-sessions',
    zValidator('param', memberParam, invalidHook),
    async (c) => {
      const services = portal();
      const { actor } = c.var.staff;
      const member = await memberInScope(
        deps.members,
        actor,
        await deps.alliances.list(),
        c.req.valid('param').id,
      );
      if (!canActOnMember(actor, member)) throw new UserFacingError(coreStrings.noPermission);
      const devices = await services.sessions.revokePortalMember(member.identityId);
      await services.loginLinks.revokeIdentity(member.identityId);
      await deps.audit.record({
        actorId: actor.identityId,
        action: 'portal.sessions.revoked',
        target: mention(personOfMember(member)),
        details: { devices },
        allianceId: member.allianceId,
      });
      return c.json(await actionResult(s, adminStrings.signedOutPortal(devices)));
    },
  );
}
