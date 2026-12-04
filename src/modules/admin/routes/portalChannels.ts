import { zValidator } from '@hono/zod-validator';
import type { Hono, MiddlewareHandler } from 'hono';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { bridgeStrings } from '../../bridge/strings.ts';
import { portalChannelBody, portalChannelParam } from '../api/schemas.ts';
import type { AdminEnv } from '../auth/session.ts';
import type { AdminChat } from '../deps.ts';
import { readPortalChannels } from '../read/portalChannels.ts';
import { adminStrings } from '../strings.ts';
import { actionResult } from './result.ts';
import type { AdminServices } from './services.ts';

/**
 * The channels and forums of the server that can be in the portal chat, and the link of one; the Admins only.
 * The routes are 404 while the bridge module is off.
 */
export function mountPortalChannelsRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  const chatOf = (): AdminChat => {
    if (deps.chat === null) throw new ApiError(404, 'not_found', adminStrings.moduleOff);
    return deps.chat;
  };
  const adminOnly: MiddlewareHandler<AdminEnv> = async (c, next) => {
    if (!c.var.staff.actor.isAdmin) throw new ApiError(403, 'forbidden', adminStrings.adminOnly);
    await next();
  };

  app.get('/api/admin/portal/channels', adminOnly, async (c) => {
    const chat = chatOf();
    return c.json(await readPortalChannels(await deps.gateway().permissionView(), chat));
  });

  app.put(
    '/api/admin/portal/channels/:channelId',
    adminOnly,
    zValidator('param', portalChannelParam, invalidHook),
    zValidator('json', portalChannelBody, invalidHook),
    async (c) => {
      const chat = chatOf();
      const { actor } = c.var.staff;
      const { channelId } = c.req.valid('param');
      const view = await deps.gateway().permissionView();
      if (!view.channels.has(channelId)) throw new ApiError(404, 'not_found', bridgeStrings.channelNotFound);
      const name = (id: string) => view.channels.get(id)?.name ?? null;
      if (c.req.valid('json').on) {
        const result = await chat.links.link(actor, channelId);
        const message =
          result.kind === 'already'
            ? bridgeStrings.alreadyLinked(channelId)
            : result.kind === 'forum'
              ? bridgeStrings.forumLinked(channelId, result.posts)
              : bridgeStrings.linked(channelId, result.loaded);
        return c.json(await actionResult(s, message, result.kind === 'linked' ? result.notes : [], name));
      }
      const { unlinked, notes } = await chat.links.unlink(actor, channelId);
      return c.json(
        await actionResult(
          s,
          unlinked ? bridgeStrings.unlinked(channelId) : bridgeStrings.notLinked(channelId),
          notes,
          name,
        ),
      );
    },
  );
}
