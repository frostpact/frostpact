import type { BotModule } from '../../core/module.ts';
import { platformKey } from '../../core/web/platformToken.ts';
import { registerLinkPurge } from '../../core/web/loginLinks.ts';
import { DiscordLogin } from '../admin/auth/discordLogin.ts';
import { PlatformLogin } from './auth/platformLogin.ts';
import { createPortalApp } from './app.ts';
import { portalCommands, registerPortalHandlers } from './command.ts';
import { createPortalDeps } from './deps.ts';
import { startPortalListeners } from './listeners.ts';
import { erasePortalData } from './erase.ts';
import { registerNotificationPurge } from './notify/notifications.ts';
import type { PushService } from './push/push.ts';
import { PORTAL_DISCORD_AREA } from './routes/auth.ts';

/** The portal of the members: its own listener on PORTAL_PORT, and /portal. */
export function createPortalModule(): BotModule {
  // The pushes still going out when the bot stops (set by register).
  let push: PushService | null = null;
  let stopListeners: (() => void) | null = null;
  return {
    name: 'portal',
    commands: portalCommands,
    register(ctx) {
      for (const needed of ['admin', 'members']) {
        if (!ctx.config.enabledModules.includes(needed)) {
          throw new Error(`The portal module needs the ${needed} module: add ${needed} to ENABLED_MODULES`);
        }
      }
      const { discordClientSecret, portalPublicUrl } = ctx.config;
      // config.ts already requires both with this module.
      if (discordClientSecret === undefined || portalPublicUrl === undefined) {
        throw new Error('The portal module needs DISCORD_CLIENT_SECRET and PORTAL_PUBLIC_URL');
      }
      const { platformPublicKey, platformUrl } = ctx.config;
      const method =
        platformPublicKey !== undefined && platformUrl !== undefined
          ? new PlatformLogin({
              key: platformKey(platformPublicKey),
              audience: portalPublicUrl,
              errorUrl: PORTAL_DISCORD_AREA.errorUrl,
              now: () => new Date(),
              logger: ctx.logger,
            })
          : new DiscordLogin({
              clientId: () => {
                const id = ctx.guild().client.application?.id;
                if (!id) throw new Error('the Discord application is not ready');
                return id;
              },
              clientSecret: discordClientSecret,
              publicUrl: portalPublicUrl,
              logger: ctx.logger,
              area: PORTAL_DISCORD_AREA,
            });
      const deps = createPortalDeps(ctx, [method]);
      push = deps.push;
      const { app, closeStreams, services } = createPortalApp(deps);
      stopListeners = startPortalListeners(deps, services);
      registerPortalHandlers(ctx, deps);
      registerLinkPurge(ctx.scheduler, deps.links, ctx.logger);
      // The bell of the app, with its clock: one service for the routes, the notices and the daily cleanup.
      registerNotificationPurge(ctx.scheduler, services.notifications, ctx.logger);
      // /unregister and Delete my data (members module) also delete the data of the portal.
      ctx.userData.onErase('portal', (id) => erasePortalData(deps, id));
      ctx.web.add('portal', ctx.config.portalPort, app, closeStreams);
    },
    async onStop() {
      // The listeners first, so nothing new starts; then the pushes still going out (the app caps the wait).
      stopListeners?.();
      await push?.idle();
    },
  };
}
