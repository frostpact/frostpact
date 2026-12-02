import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { invalidHook } from '../../../core/web/errors.ts';
import { linkAnswerBody } from '../api/schemas.ts';
import { requirePortalPerson, type PortalEnv } from '../auth/session.ts';
import type { PortalServices } from './services.ts';

/** The Discord account that asks to be linked to the member, and their answer. */
export function mountLinkRequestRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps, discordLink } = s;

  app.get('/api/portal/link-requests', async (c) => {
    const { who } = requirePortalPerson(c);
    return c.json({ request: await discordLink.pending(who.person.id, deps.now()) });
  });

  app.post('/api/portal/link-requests/:id', zValidator('json', linkAnswerBody, invalidHook), async (c) => {
    const { who } = requirePortalPerson(c);
    const { answer } = c.req.valid('json');
    await discordLink.answer(who.person.id, c.req.param('id'), answer === 'confirm', deps.now());
    return c.body(null, 204);
  });
}
