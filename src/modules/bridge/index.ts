import { GatewayIntentBits, Partials } from 'discord.js';
import type { BotModule } from '../../core/module.ts';
import { ERASE_JOB, deleteOnDiscordJob, eraseBridgeData } from './erase.ts';
import { catchUpInBackground } from './inbox.ts';
import { listenForChat } from './discordEvents.ts';
import { ensureMediaDirs } from './files.ts';
import { bridgeServices } from './services.ts';
import { bridgeStrings } from './strings.ts';

/** The chat of the portal: the linked channels in both directions. Needs members. */
export function createBridgeModule(): BotModule {
  return {
    name: 'bridge',
    commands: [],
    // MessageContent is privileged: its toggle in the Developer Portal must be on, or the login fails.
    intents: [
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMessageReactions,
    ],
    partials: [Partials.Message, Partials.Reaction],
    register(ctx) {
      if (!ctx.config.enabledModules.includes('members')) throw new Error(bridgeStrings.needsMembers);
      ensureMediaDirs(ctx.config.portalMediaDir);
      const s = bridgeServices(ctx);
      ctx.scheduler.registerRecurring('bridge.purge_uploads', 10 * 60_000, async () => {
        await s.uploads.purge();
        await s.uploads.sweep();
      });
      ctx.scheduler.registerRecurring('bridge.trim_media', 60 * 60_000, async () => {
        await s.media.trim();
        await s.media.sweep();
      });
      // The posts of the linked forums: the active ones and those archived since the last reading (D14).
      ctx.scheduler.registerRecurring('bridge.sync_forums', 10 * 60_000, async () => {
        await s.forumSync.sync('recent');
      });
      // Delete my data and /unregister: the portal messages leave the database now and Discord in a job.
      ctx.scheduler.register(ERASE_JOB, deleteOnDiscordJob(s));
      ctx.userData.onErase('bridge', (id) => eraseBridgeData(s, id));
      // The rest registers here.
    },
    async listen(client, ctx) {
      const s = bridgeServices(ctx);
      // Before the login: the places are in memory before the first event of Discord, so none is dropped as "not
      // linked"; the inbox holds the events until the catch-up has listed the channels (it reads where the bot stopped).
      await s.linked.refresh();
      s.inbox.hold();
      listenForChat(client, {
        guildId: ctx.config.guildId,
        linked: s.linked,
        inbox: s.inbox,
        links: s.links,
        forums: s.forumSync,
        logger: ctx.logger,
      });
    },
    async onStop(ctx) {
      const s = bridgeServices(ctx);
      // The waits between attempts end here: what is still `sending` is failed at the next start (failStuck). The link
      // of the open tickets ends after the one on its way.
      s.outbox.stop();
      s.forumSync.stop();
      await Promise.all([s.outbox.idle(), s.links.stop(), s.forumSync.idle()]);
    },
    async onReady(ctx) {
      const s = bridgeServices(ctx);
      try {
        // What was on its way when the bot stopped is failed before the recovery.
        try {
          await s.outbox.failStuck();
        } catch (err) {
          ctx.logger.warn({ err }, 'portal chat: could not fail the messages that were on their way');
        }
        try {
          await s.links.dropMissing();
        } catch (err) {
          ctx.logger.warn({ err }, 'portal chat: could not look for deleted channels');
        }
        // The forums: every post again, in the background (a link a stop cut short ends here, D14).
        s.forumSync
          .sync('full')
          .catch((err: unknown) => ctx.logger.warn({ err }, 'portal forums: could not read the forums'));
        // The channels of the open tickets, in the background (one webhook each): only with the portal and the tickets on.
        const enabled = ctx.config.enabledModules;
        if (enabled.includes('portal') && enabled.includes('tickets')) {
          s.links
            .linkOpenTickets()
            .catch((err: unknown) =>
              ctx.logger.warn({ err }, 'portal tickets: could not link the open tickets'),
            );
        }
      } finally {
        // The events held since the listener wait for it: it runs whatever happened above.
        catchUpInBackground(s.inbox, ctx.logger);
      }
    },
  };
}
