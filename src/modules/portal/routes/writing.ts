import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { draftParam, writingDraftBody } from '../api/schemas.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { portalStrings } from '../strings.ts';
import type { PortalServices } from './services.ts';

export const WRITING_DRAFTS_PATH = '/api/portal/writing/drafts';

/** The writing help of the forums: ask for a draft, open it again, save an update. */
export function mountWritingRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const drafts = () => {
    const d = s.chat?.drafts;
    if (!d) throw new ApiError(404, 'not_found', portalStrings.moduleOff);
    return d;
  };
  app.post(WRITING_DRAFTS_PATH, zValidator('json', writingDraftBody, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    return c.json({ draft: await drafts().request(who, c.req.valid('json')) }, 201);
  });
  app.get(`${WRITING_DRAFTS_PATH}/:id`, zValidator('param', draftParam, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    return c.json({ draft: await drafts().get(who, c.req.valid('param').id) });
  });
  app.post(`${WRITING_DRAFTS_PATH}/:id/save`, zValidator('param', draftParam, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    return c.json(await drafts().save(who, c.req.valid('param').id));
  });
}
