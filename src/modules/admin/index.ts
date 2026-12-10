import type { BotModule } from '../../core/module.ts';
import { createAdminApp } from './app.ts';
import { DiscordLogin } from './auth/discordLogin.ts';
import { createAdminDeps } from './deps.ts';

/** The staff web panel: its own listener, no Discord commands. */
export function createAdminModule(): BotModule {
  return {
    name: 'admin',
    commands: [],
    register(ctx) {
      // The panel shows the members module's data and acts through its services.
      if (!ctx.config.enabledModules.includes('members')) {
        throw new Error('The admin module needs the members module: add members to ENABLED_MODULES');
      }
      const { discordClientSecret, adminPublicUrl } = ctx.config;
      // config.ts already requires both with this module.
      if (discordClientSecret === undefined || adminPublicUrl === undefined) {
        throw new Error('The admin module needs DISCORD_CLIENT_SECRET and ADMIN_PUBLIC_URL');
      }
      // The way to sign in of the panel. In platform mode (PLATFORM_PUBLIC_KEY and PLATFORM_URL) there is none: the panel
      // takes the identity the platform signs on each request. No other variable or option adds one.
      const discord = new DiscordLogin({
        clientId: () => {
          const id = ctx.guild().client.application?.id;
          if (!id) throw new Error('the Discord application is not ready');
          return id;
        },
        clientSecret: discordClientSecret,
        publicUrl: adminPublicUrl,
        logger: ctx.logger,
      });
      const { app, closeStreams } = createAdminApp(
        createAdminDeps(ctx, ctx.config.platform === null ? [discord] : []),
      );
      ctx.web.add('admin', ctx.config.adminPort, app, closeStreams);
    },
  };
}
