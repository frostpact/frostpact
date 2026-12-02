import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { addFarmBody, addFarmManualBody, giftcodesBody } from '../api/schemas.ts';
import type { AddFarmResult } from '../api/types.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { portalStrings } from '../strings.ts';
import type { PortalServices } from './services.ts';

/** The farms and their gift codes; the same rules as /account. */
export function mountAccountRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { accounts } = s.deps;

  app.post('/api/portal/accounts', zValidator('json', addFarmBody, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    const r = await accounts.addFarm(who.person.id, c.req.valid('json').fid, s.deps.now());
    const result: AddFarmResult =
      r.kind === 'added'
        ? { kind: 'added', nickname: r.nickname, state: r.kid }
        : { kind: 'manual', fid: r.fid, reason: r.reason };
    return c.json(result);
  });

  app.post('/api/portal/accounts/manual', zValidator('json', addFarmManualBody, invalidHook), async (c) => {
    const { who } = requireApproved(c);
    const { fid, nickname, state } = c.req.valid('json');
    const r = await accounts.addFarmManual(who.person.id, fid, { nickname, state }, s.deps.now());
    const result: AddFarmResult = { kind: 'added', nickname: r.nickname, state: r.kid };
    return c.json(result);
  });

  app.delete('/api/portal/accounts/:fid', async (c) => {
    const { who } = requireApproved(c);
    await accounts.removeFarm(who.person.id, c.req.param('fid'));
    return c.body(null, 204);
  });

  app.put(
    '/api/portal/accounts/:fid/giftcodes',
    zValidator('json', giftcodesBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      // Nothing redeems the codes (no module or no GIFTCODE_SIGN_KEY): no setting to change.
      if (!s.deps.modules.giftcodes) throw new ApiError(404, 'not_found', portalStrings.moduleOff);
      const count = await accounts.setGiftcodes(who.person.id, c.req.valid('json').on, c.req.param('fid'));
      return c.json({ count });
    },
  );
}
