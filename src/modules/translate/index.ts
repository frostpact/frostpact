import { GatewayIntentBits, Partials } from 'discord.js';
import type { BotModule } from '../../core/module.ts';
import { listenForFlags, type ReactionDeps } from './handlers/reactions.ts';
import { registerTranslateHandlers, translateCommands } from './handlers/translate.ts';
import { DELETE_REPLY_JOB, ReactionService } from './reactionService.ts';
import { translateParts } from './shared.ts';
import { PURGE_EVERY_MS, PURGE_JOB } from './translateService.ts';

export function createTranslateModule(): BotModule {
  let flagDeps: ReactionDeps | undefined;
  return {
    name: 'translate',
    commands: translateCommands,
    // Reactions on messages the bot has not cached: Message and Reaction partials. The text of the message is read
    // from the API (Message Content toggle of the app), so the privileged intent is not asked at login.
    intents: [GatewayIntentBits.GuildMessageReactions],
    partials: [Partials.Message, Partials.Reaction],
    register(ctx) {
      const { config } = ctx;
      const { deps, service } = translateParts(ctx);
      const reactions = new ReactionService(deps, service);
      ctx.scheduler.register(DELETE_REPLY_JOB, (payload) => reactions.deleteReply(payload));
      ctx.scheduler.registerRecurring(PURGE_JOB, PURGE_EVERY_MS, (_payload, job) => service.purge(job.now));
      // Delete my data and /unregister (members module) also delete the translations of the user's messages.
      ctx.userData.onErase('translate', (identityId) => service.eraseUser(identityId));
      registerTranslateHandlers(ctx.router, service, ctx.identities);
      flagDeps = {
        guildId: config.guildId,
        flags: deps.flags,
        reactions,
        identities: ctx.identities,
        logger: ctx.logger,
      };
    },
    listen(client) {
      if (flagDeps) listenForFlags(client, flagDeps);
    },
  };
}
