import type { Hono } from 'hono';
import { GiftCodeRepo } from '../../giftcodes/giftCodeRepo.ts';
import type { PortalGiftCodes } from '../api/types.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { readGiftCodes } from '../read/giftcodes.ts';
import type { PortalServices } from './services.ts';

/** The gift codes of the last days and the result of each account. */
export function mountGiftCodeRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  const repo = new GiftCodeRepo(deps.db);
  app.get('/api/portal/giftcodes', async (c) => {
    const { who } = requireApproved(c);
    if (!deps.modules.giftcodes) {
      const off: PortalGiftCodes = { enabled: false, paused: false, codes: [] };
      return c.json(off);
    }
    const [accounts, queue] = await Promise.all([deps.members.accounts(who.person.id), repo.queue()]);
    return c.json(
      await readGiftCodes(deps.db, {
        accounts,
        paused: queue.paused,
        backfillDays: deps.backfillDays,
        now: deps.now(),
      }),
    );
  });
}
