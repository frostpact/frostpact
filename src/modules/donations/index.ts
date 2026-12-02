import { bestEffort } from '../../core/bestEffort.ts';
import type { BotModule } from '../../core/module.ts';
import { AnnounceService, registerAnnounceJob } from './announceService.ts';
import { DonationRepo } from './donationRepo.ts';
import { renderGifInWorker } from './gif/renderInWorker.ts';
import { donationsStrings as s } from './strings.ts';
import { KOFI_WEBHOOK_PATH, KofiWebhook } from './webhook.ts';

/** Ko-fi donations announced in #supporters. */
export function createDonationsModule(): BotModule {
  return {
    name: 'donations',
    commands: [],
    register(ctx) {
      const token = ctx.config.kofiVerificationToken;
      // config.ts already requires it with this module.
      if (token === undefined) throw new Error('The donations module needs KOFI_VERIFICATION_TOKEN');
      const repo = new DonationRepo(ctx.db, ctx.scheduler);
      const webhook = new KofiWebhook({
        repo,
        audit: ctx.audit,
        logger: ctx.logger,
        token,
        clock: () => new Date(),
      });
      ctx.http.route('POST', KOFI_WEBHOOK_PATH, (req) => webhook.handle(req));
      const announce = new AnnounceService({
        repo,
        gateway: ctx.gateway,
        setup: ctx.setup,
        audit: ctx.audit,
        logger: ctx.logger,
        renderGif: (opts) => renderGifInWorker(opts),
      });
      registerAnnounceJob(ctx.scheduler, announce);
    },
    async onReady(ctx) {
      await bestEffort(ctx.logger, '#supporters check', async () => {
        if ((await ctx.setup.channelId('supporters', null)) !== null) return;
        ctx.logger.warn('#supporters is missing: run /setup apply');
        await ctx.audit.notify(s.supportersMissingAtStartup);
      });
    },
  };
}
