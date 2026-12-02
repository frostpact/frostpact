import { zValidator } from '@hono/zod-validator';
import type { Hono, MiddlewareHandler } from 'hono';
import { ApiError, invalidHook, webStrings } from '../../../core/web/errors.ts';
import { viewerOf } from '../../bridge/access.ts';
import type { BridgeMessageRow } from '../../bridge/repo.ts';
import { rowIdOf } from '../chat/ids.ts';
import { channelParam, editBody, messageParam, pageQuery, sendBody } from '../api/schemas.ts';
import type { ChatMessageEvent } from '../api/types.ts';
import type { PortalPerson } from '../auth/portalAuth.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { requireChat, type PortalServices } from './services.ts';

/** The channels, their messages, and writing, editing, deleting and sending again. */
export function mountChatRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  // Without the bridge every route of the chat is the same 404, before any validation or permission.
  const chatOnly: MiddlewareHandler<PortalEnv> = async (_c, next) => {
    requireChat(s);
    await next();
  };
  app.use('/api/portal/channels', chatOnly);
  app.use('/api/portal/channels/*', chatOnly);
  app.use('/api/portal/messages/*', chatOnly);

  const event = async (row: BridgeMessageRow, who: PortalPerson): Promise<ChatMessageEvent> => {
    const { messages, names } = await requireChat(s).reader.render([row], viewerOf(who));
    const message = messages[0];
    if (!message) throw new Error('the message was not rendered');
    return { message, names };
  };

  app.get('/api/portal/channels', async (c) => {
    const { who } = requireApproved(c);
    const { reader } = requireChat(s);
    return c.json({ channels: await reader.channels(viewerOf(who)) });
  });

  app.get(
    '/api/portal/channels/:id/messages',
    zValidator('param', channelParam, invalidHook),
    zValidator('query', pageQuery, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      const { reader } = requireChat(s);
      const { id } = c.req.valid('param');
      const { before, limit } = c.req.valid('query');
      // An id that is not a number a row can have is a bad request.
      const from = before === undefined ? null : rowIdOf(before);
      if (before !== undefined && from === null) throw new ApiError(400, 'invalid', webStrings.invalid);
      return c.json(await reader.page(viewerOf(who), id, from, limit));
    },
  );

  app.post(
    '/api/portal/channels/:id/messages',
    zValidator('param', channelParam, invalidHook),
    zValidator('json', sendBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      const { writer } = requireChat(s);
      const row = await writer.send(who, c.req.valid('param').id, c.req.valid('json'));
      return c.json(await event(row, who), 201);
    },
  );

  app.patch(
    '/api/portal/messages/:id',
    zValidator('param', messageParam, invalidHook),
    zValidator('json', editBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      const { writer } = requireChat(s);
      const row = await writer.edit(who, c.req.valid('param').id, c.req.valid('json').content);
      return c.json(await event(row, who));
    },
  );

  app.delete('/api/portal/messages/:id', zValidator('param', messageParam, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    const { writer } = requireChat(s);
    await writer.remove(who, c.req.valid('param').id);
    return c.body(null, 204);
  });

  app.post('/api/portal/messages/:id/retry', zValidator('param', messageParam, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    const { writer } = requireChat(s);
    return c.json(await event(await writer.retry(who, c.req.valid('param').id), who));
  });
}
