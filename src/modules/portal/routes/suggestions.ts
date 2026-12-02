import { zValidator } from '@hono/zod-validator';
import type { Hono, MiddlewareHandler } from 'hono';
import { invalidHook } from '../../../core/web/errors.ts';
import {
  suggestionBody,
  suggestionParam,
  suggestionsQuery,
  suggestionStatusBody,
  voteBody,
} from '../api/schemas.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { requireSuggestions, type PortalServices } from './services.ts';

/** The suggestions and one suggestion; the new suggestion, the vote and the status. */
export function mountSuggestionRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  // Without the suggestions module every route is the same 404, before any validation.
  const suggestionsOnly: MiddlewareHandler<PortalEnv> = async (_c, next) => {
    requireSuggestions(s);
    await next();
  };
  app.use('/api/portal/suggestions', suggestionsOnly);
  app.use('/api/portal/suggestions/*', suggestionsOnly);

  app.get('/api/portal/suggestions', zValidator('query', suggestionsQuery, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    return c.json(await requireSuggestions(s).list(who, c.req.valid('query')));
  });

  app.get('/api/portal/suggestions/:id', zValidator('param', suggestionParam, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    return c.json(await requireSuggestions(s).get(who, Number(c.req.valid('param').id)));
  });

  app.post('/api/portal/suggestions', zValidator('json', suggestionBody, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    return c.json(await requireSuggestions(s).create(who, c.req.valid('json')), 201);
  });

  app.put(
    '/api/portal/suggestions/:id/vote',
    zValidator('param', suggestionParam, invalidHook),
    zValidator('json', voteBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      return c.json(
        await requireSuggestions(s).vote(who, Number(c.req.valid('param').id), c.req.valid('json').value),
      );
    },
  );

  app.put(
    '/api/portal/suggestions/:id/status',
    zValidator('param', suggestionParam, invalidHook),
    zValidator('json', suggestionStatusBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      await requireSuggestions(s).status(who, Number(c.req.valid('param').id), c.req.valid('json'));
      return c.body(null, 204);
    },
  );
}
