import { Client, Events, Status, type Guild } from 'discord.js';
import { AccountEvents } from './core/accountEvents.ts';
import { Notices } from './core/notices.ts';
import { ActorService } from './core/actor.ts';
import { registerCreditsMetrics } from './core/credits/metrics.ts';
import { createCreditsService } from './core/credits/service.ts';
import { createAiServices, registerAiHousekeeping } from './core/ai/services.ts';
import { registerAiMetrics } from './core/ai/metrics.ts';
import { AuditLog } from './core/audit.ts';
import { BOT_GUILD_PERMISSIONS } from './core/botPermissions.ts';
import { DEFAULT_MONITOR_PORT, type Config } from './core/config.ts';
import { createDb, migrateDatabase, pingDb } from './core/db/client.ts';
import { leaveForeignGuilds, watchForeignGuilds } from './core/foreignGuilds.ts';
import { DiscordGuildGateway } from './core/gateway/discord.ts';
import type { GuildGateway } from './core/gateway/types.ts';
import { HEALTH_INTERVAL_MS, startHealthMonitor, type HealthMonitor } from './core/health.ts';
import { discordCacheMetrics } from './core/discordCache.ts';
import { HttpServer } from './core/http.ts';
import { clientOptions } from './core/intents.ts';
import { IdentityRepo } from './core/identity/identityRepo.ts';
import { InteractionRouter } from './core/interactions/router.ts';
import { LiveBus } from './core/live.ts';
import { createLogger } from './core/logger.ts';
import { DrizzleManagedStore } from './core/managed.ts';
import { countRateLimits, createMetrics, healthMetrics, logCounter, packageVersion } from './core/metrics.ts';
import type { ModuleContext } from './core/module.ts';
import { createMonitorServer } from './core/monitor.ts';
import { PanelRegistry } from './core/panels.ts';
import { ProfileSections } from './core/profileSections.ts';
import { Scheduler } from './core/scheduler.ts';
import { SessionStore } from './core/sessions.ts';
import { UserDataRegistry } from './core/userData.ts';
import { WebListeners } from './core/web/listeners.ts';
import { registerSessionPurge, WebSessionStore } from './core/web/sessions.ts';
import { selectModules } from './modules/index.ts';
import { AllianceRepo } from './modules/structure/allianceRepo.ts';
import { SetupService } from './modules/structure/setupService.ts';
import { structureStrings } from './modules/structure/strings.ts';
import { loadTemplate } from './modules/structure/template.ts';

const MODULE_STOP_MS = 5_000;

export async function startApp(config: Config): Promise<() => Promise<void>> {
  // The metrics first: the logger counts its warnings and errors there.
  const metrics = createMetrics({ version: packageVersion(), gitSha: config.gitSha });
  const logger = createLogger(config.logLevel, undefined, logCounter(metrics));
  // The migrations first, on a pool of their own without the limit of the statements.
  await migrateDatabase(config.databaseUrl);
  const dbh = createDb(config.databaseUrl);
  // An idle client error (e.g. Postgres restart) would otherwise be an unhandled 'error' event and crash the process.
  dbh.pool.on('error', (err) => logger.error({ err }, 'postgres pool error'));
  const template = loadTemplate(config.configDir);

  let guild: Guild | undefined;
  let gateway: GuildGateway | undefined;
  let ready = false;
  const getGateway = (): GuildGateway => {
    if (!gateway) throw new Error('Discord gateway not ready yet');
    return gateway;
  };
  const getGuild = (): Guild => {
    if (!guild) throw new Error('Guild not ready yet');
    return guild;
  };

  const managed = new DrizzleManagedStore(dbh.db);
  const alliances = new AllianceRepo(dbh.db);
  const panels = new PanelRegistry();
  const router = new InteractionRouter(logger);
  const setup = new SetupService({
    db: dbh.db,
    gateway: getGateway,
    template: () => template,
    panels,
    managed,
    alliances,
    adminRoleId: config.adminRoleId,
    logger,
  });
  const live = new LiveBus(logger);
  const identities = new IdentityRepo(dbh.db);
  const audit = new AuditLog(
    dbh.db,
    async (text) => {
      const channelId = await setup.channelId('bot-log', null);
      if (!channelId) return;
      // A hung Discord call must never block the staff action that is being logged.
      await Promise.race([
        getGateway().sendMessage(channelId, { content: text, allowedMentions: { parse: [] } }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('bot-log timeout')), 10_000).unref()),
      ]);
    },
    logger,
    live,
    identities,
  );
  const scheduler = new Scheduler(dbh.db, logger, {
    onPermanentFailure: async (job) => {
      await audit.notify(`⛔ Job **${job.type}** (#${job.id}) failed permanently: ${job.error}`);
    },
  });
  const userData = new UserDataRegistry();
  const ai = createAiServices({ db: dbh.db, audit, logger, now: () => new Date() });
  registerAiHousekeeping({ scheduler, userData, ledger: ai.ledger, logger });
  // Read at each scrape: the AI features register themselves when the modules do, below.
  registerAiMetrics({
    registry: metrics,
    settings: ai.settings,
    ledger: ai.ledger,
    logger,
    now: () => new Date(),
  });
  // Without PLATFORM_TOKEN there is no credits service: the two credits jobs get an idle handler and no row is created.
  const credits = createCreditsService({ config, db: dbh.db, scheduler, logger, now: () => new Date() });
  await credits?.start();
  if (credits) registerCreditsMetrics({ registry: metrics, credits, logger });
  const http = new HttpServer(logger);
  const web = new WebListeners(logger);
  registerSessionPurge(scheduler, new WebSessionStore(dbh.db), logger);
  const ctx: ModuleContext = {
    config,
    db: dbh.db,
    logger,
    router,
    scheduler,
    http,
    web,
    live,
    sessions: new SessionStore(dbh.db),
    panels,
    audit,
    identities,
    managed,
    actors: new ActorService(
      managed,
      config.adminRoleId,
      async () => new Set((await alliances.listActive()).map((a) => a.id)),
      identities,
    ),
    setup,
    alliances,
    userData,
    profileSections: new ProfileSections(),
    accountEvents: new AccountEvents(),
    notices: new Notices(),
    ai,
    credits,
    metrics,
    gateway: getGateway,
    guild: getGuild,
  };

  const modules = selectModules(config.enabledModules);
  for (const m of modules) m.register(ctx);

  const client = new Client(clientOptions(modules));
  client.on(Events.InteractionCreate, (interaction) => void router.dispatch(interaction));
  client.on(Events.Error, (err) => logger.error({ err }, 'discord client error'));
  // An installation serves one server: any other the bot is added to is left (the start sweeps the earlier ones).
  const foreign = { guildId: config.guildId, logger, notify: (text: string) => audit.notify(text) };
  watchForeignGuilds(client, foreign);
  for (const m of modules) await m.listen?.(client, ctx);

  countRateLimits(metrics, client.rest);
  discordCacheMetrics(metrics, client);
  let health: HealthMonitor | null = null;
  const lastHealth = () => health?.current() ?? null;
  healthMetrics(metrics, { health: lastHealth, ping: () => client.ws.ping });
  // Whatever the modules, before the login: /healthz answers 503 (starting) until the first health check after the ready.
  const monitor =
    config.monitorPort === null
      ? null
      : createMonitorServer({
          logger,
          metrics,
          health: lastHealth,
          now: Date.now,
          // The checks run every interval: a state older than three of them is stale.
          maxAgeMs: 3 * HEALTH_INTERVAL_MS,
        });
  if (monitor === null || config.monitorPort === null) {
    logger.warn(
      { port: DEFAULT_MONITOR_PORT },
      `monitor listener off: MONITOR_PORT is not set and ${DEFAULT_MONITOR_PORT} is used by another listener; set MONITOR_PORT to serve /healthz and /metrics`,
    );
  } else {
    logger.info({ port: await monitor.start(config.monitorPort) }, 'monitor listening');
  }

  const readyPromise = new Promise<void>((resolve, reject) => {
    client.once(Events.ClientReady, (c) => {
      void (async () => {
        guild = await c.guilds.fetch(config.guildId);
        gateway = new DiscordGuildGateway(guild, config.brandName);
        // Every server other than GUILD_ID the bot is in (the first start after an update included), left in the background: the start goes on.
        void leaveForeignGuilds([...c.guilds.cache.values()], foreign);
        for (const m of modules) await m.onReady?.(ctx);
        const missing = (await guild.members.fetchMe()).permissions.missing([...BOT_GUILD_PERMISSIONS]);
        if (missing.length > 0) {
          logger.warn({ missing }, 'bot is missing server permissions');
          await audit.notify(`⚠️ The bot is missing these server permissions: ${missing.join(', ')}`);
        }
        await guild.commands.set(modules.flatMap((m) => m.commands));
        // A panel Discord rejects must never keep the bot from starting: single panels are already skipped,
        // anything else (e.g. the database) is reported and startup goes on.
        const refreshed = await setup.refreshPanels().catch(async (err: unknown) => {
          logger.error({ err }, 'could not refresh panels at startup');
          await audit.notify(structureStrings.panelsRefreshFailed);
          return 0;
        });
        await scheduler.ensureRecurring();
        scheduler.start();
        ready = true;
        logger.info({ guild: guild.name, modules: config.enabledModules, refreshed }, 'bot ready');
      })().then(resolve, reject);
    });
  });

  await client.login(config.discordToken);
  await readyPromise;

  // The web listeners (the staff panel) need the server for the actor of every request: after the ready.
  if (web.names().length > 0) await web.start();

  // Only modules that receive webhooks register routes; without them nothing listens.
  if (http.hasRoutes()) {
    const port = await http.start(config.httpPort);
    logger.info({ port }, 'http server listening');
  }

  health = startHealthMonitor({
    intervalMs: HEALTH_INTERVAL_MS,
    // Deprecated: kept for health checks that still read the file; the official compose file calls /healthz.
    heartbeatPath: '/tmp/heartbeat',
    pushUrl: config.uptimePushUrl,
    logger,
    probe: {
      ready: () => ready,
      discord: () => client.ws.status === Status.Ready,
      database: () => pingDb(dbh.pool),
    },
  });

  return async () => {
    ready = false;
    void health?.stop();
    await monitor?.stop();
    await web.stop();
    await http.stop();
    await scheduler.stop(20_000);
    // The modules stop: the chat ends the waits between attempts and finishes the delivery on its way, for a few
    // seconds at most; a message still waiting stays `sending` and the next start fails it.
    for (const m of modules) {
      if (!m.onStop) continue;
      await Promise.race([
        Promise.resolve()
          .then(() => m.onStop?.(ctx))
          .catch((err: unknown) => logger.warn({ err, module: m.name }, 'module did not stop cleanly')),
        new Promise((r) => setTimeout(r, MODULE_STOP_MS).unref()),
      ]);
    }
    await client.destroy();
    await dbh.close();
    logger.info('shutdown complete');
  };
}
