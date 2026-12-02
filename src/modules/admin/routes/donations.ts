import { zValidator } from '@hono/zod-validator';
import type { Hono, MiddlewareHandler } from 'hono';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { formatDonationLinks } from '../../structure/donations.ts';
import { donationSettingsBody, donationsQuery } from '../api/schemas.ts';
import type { AdminEnv } from '../auth/session.ts';
import { DonationsReader, monthOf } from '../read/donations.ts';
import { adminStrings } from '../strings.ts';
import type { AdminServices } from './services.ts';

/**
 * The Ko-fi payments and the #donations panel, for the Admins only. The payments
 * need the donations module; the panel is the structure module's, saved through DonationsService as Edit donations.
 */
export function mountDonationsRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  const reader = new DonationsReader({ db: deps.db });
  const adminReads: MiddlewareHandler<AdminEnv> = async (c, next) => {
    if (!c.var.staff.actor.isAdmin) throw new ApiError(403, 'forbidden', adminStrings.adminOnly);
    await next();
  };
  const moduleOn: MiddlewareHandler<AdminEnv> = async (_c, next) => {
    if (!deps.modules.donations) throw new ApiError(404, 'not_found', adminStrings.moduleOff);
    await next();
  };

  app.get(
    '/api/admin/donations',
    moduleOn,
    adminReads,
    zValidator('query', donationsQuery, invalidHook),
    async (c) => {
      const { month, tests } = c.req.valid('query');
      return c.json(await reader.page(month ?? monthOf(deps.now()), tests === '1'));
    },
  );

  app.get('/api/admin/donations/settings', adminReads, async (c) =>
    c.json(await reader.panel(await deps.donations.get())),
  );

  // The links as the lines of the form ("Label | https://…"): the service reads them back, one validation only.
  app.put(
    '/api/admin/donations/settings',
    zValidator('json', donationSettingsBody, invalidHook),
    async (c) => {
      const body = c.req.valid('json');
      await deps.donations.update(c.var.staff.actor, {
        description: body.description,
        monthlyCosts: body.monthlyCosts,
        linksText: formatDonationLinks(body.links),
        goalText: body.monthlyGoal,
        coffeeText: body.coffeePrice,
      });
      return c.json(await reader.panel(await deps.donations.get()));
    },
  );
}
