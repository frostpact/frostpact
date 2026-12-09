import { EmbedBuilder } from 'discord.js';
import type { BotModule } from '../../core/module.ts';
import { createGiftcodesDeps } from './deps.ts';
import { GiftCodeService, POLL_EVERY_MS, POLL_JOB } from './giftCodeService.ts';
import { giftcodeCommands, registerGiftcodeHandlers } from './handlers/giftcodes.ts';
import { registerGiftcodeMetrics } from './metrics.ts';
import { REDEEM_JOB, RedeemWorker } from './redeemWorker.ts';
import { giftcodesStrings as s } from './strings.ts';
import { panelButtons } from './ui.ts';

const GIFTCODE_COLOR = 0xe67e22;

export function createGiftcodesModule(): BotModule {
  return {
    name: 'giftcodes',
    commands: giftcodeCommands,
    register(ctx) {
      // Who gets the codes (approved members, their accounts, their gift code setting) is the members module's data.
      if (!ctx.config.enabledModules.includes('members')) {
        throw new Error('The giftcodes module needs the members module: add members to ENABLED_MODULES');
      }
      const deps = createGiftcodesDeps(ctx);
      registerGiftcodeMetrics({ registry: ctx.metrics, repo: deps.repo, logger: ctx.logger });
      const redeems = deps.redeemer !== null;
      // The project ships no sign key: without one the module only posts the new codes.
      if (!redeems) {
        ctx.logger.info(
          'GIFTCODE_SIGN_KEY is not set: new gift codes are posted in #gift-codes, never redeemed',
        );
      }
      const worker = new RedeemWorker(deps);
      const service = new GiftCodeService(deps);
      ctx.panels.defineHeader('giftcodes', () =>
        new EmbedBuilder()
          .setTitle(s.panelTitle)
          .setDescription(redeems ? s.panelBody : s.panelBodyNoRedeem)
          .setColor(GIFTCODE_COLOR),
      );
      ctx.panels.addButtons('giftcodes', 10, () => panelButtons());
      // The job stays without a key: one left from a start with the key ends at once.
      ctx.scheduler.register(REDEEM_JOB, () => worker.run());
      ctx.scheduler.registerRecurring(POLL_JOB, POLL_EVERY_MS, (_payload, job) => service.poll(job.now));
      // Delete my data and /unregister (members module) also delete the gift code rows.
      ctx.userData.onErase('giftcodes', (userId) => service.eraseUser(userId));
      // Accounts that start taking codes (approval, a farm, /account giftcodes, Turn on) get the recent ones at once.
      ctx.accountEvents.onGiftcodesOn('giftcodes', () => service.accountsOn());
      // /profile shows how the codes went for the accounts: nothing to show when nothing redeems them.
      if (redeems) ctx.profileSections.add('giftcodes', (userId) => service.profile(userId));
      registerGiftcodeHandlers(ctx, service);
    },
  };
}
