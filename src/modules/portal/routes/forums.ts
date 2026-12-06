import { zValidator } from '@hono/zod-validator';
import type { Hono, MiddlewareHandler } from 'hono';
import { invalidHook } from '../../../core/web/errors.ts';
import { viewerOf } from '../../bridge/access.ts';
import {
  changePostBody,
  createPostBody,
  forumParam,
  forumPostParam,
  forumPostsQuery,
} from '../api/schemas.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { requireChat, type PortalServices } from './services.ts';

/** The path that makes a post: its JSON may be larger than the 16 KB of the other routes (see app.ts). */
export const FORUM_POSTS_PATH = '/api/portal/forums/:id/posts';

/** The forums an Admin linked: a forum, the page of its posts, a post. Their messages go through the chat routes. */
export function mountForumRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  // Without the bridge every route of the forums is the same 404, before any validation or permission.
  const chatOnly: MiddlewareHandler<PortalEnv> = async (_c, next) => {
    requireChat(s);
    await next();
  };
  app.use('/api/portal/forums/*', chatOnly);

  app.get('/api/portal/forums/:id', zValidator('param', forumParam, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    return c.json(await requireChat(s).forums.forum(viewerOf(who), c.req.valid('param').id));
  });

  app.get(
    '/api/portal/forums/:id/posts',
    zValidator('param', forumParam, invalidHook),
    zValidator('query', forumPostsQuery, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      const q = c.req.valid('query');
      return c.json(
        await requireChat(s).forums.posts(viewerOf(who), c.req.valid('param').id, {
          ...(q.sort === undefined ? {} : { sort: q.sort }),
          tags: q.tags === undefined ? [] : q.tags.split(','),
          q: q.q ?? '',
          ...(q.cursor === undefined ? {} : { cursor: q.cursor }),
          limit: q.limit,
        }),
      );
    },
  );

  app.post(
    FORUM_POSTS_PATH,
    zValidator('param', forumParam, invalidHook),
    zValidator('json', createPostBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      return c.json(
        await requireChat(s).posts.create(who, c.req.valid('param').id, c.req.valid('json')),
        201,
      );
    },
  );

  app.get(
    '/api/portal/forums/:id/posts/:postId',
    zValidator('param', forumPostParam, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      const { id, postId } = c.req.valid('param');
      return c.json(await requireChat(s).forums.post(viewerOf(who), id, postId));
    },
  );

  app.patch(
    '/api/portal/forums/:id/posts/:postId',
    zValidator('param', forumPostParam, invalidHook),
    zValidator('json', changePostBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      const { id, postId } = c.req.valid('param');
      await requireChat(s).posts.change(who, id, postId, c.req.valid('json'));
      return c.body(null, 204);
    },
  );

  app.delete(
    '/api/portal/forums/:id/posts/:postId',
    zValidator('param', forumPostParam, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      const { id, postId } = c.req.valid('param');
      await requireChat(s).posts.remove(who, id, postId);
      return c.body(null, 204);
    },
  );
}
