import type { Registry } from '@prometheus-io/client';
import type {
  Client,
  GatewayIntentBits,
  Guild,
  Partials,
  RESTPostAPIApplicationCommandsJSONBody,
} from 'discord.js';
import type { AllianceRepo } from '../modules/structure/allianceRepo.ts';
import type { SetupService } from '../modules/structure/setupService.ts';
import type { AccountEvents } from './accountEvents.ts';
import type { ActorService } from './actor.ts';
import type { AiServices } from './ai/services.ts';
import type { CreditsService } from './credits/service.ts';
import type { AuditLog } from './audit.ts';
import type { Config } from './config.ts';
import type { Db } from './db/client.ts';
import type { GuildGateway } from './gateway/types.ts';
import type { IdentityRepo } from './identity/identityRepo.ts';
import type { HttpServer } from './http.ts';
import type { InteractionRouter } from './interactions/router.ts';
import type { LiveBus } from './live.ts';
import type { Logger } from './logger.ts';
import type { Notices } from './notices.ts';
import type { ManagedStore } from './managed.ts';
import type { PanelRegistry } from './panels.ts';
import type { ProfileSections } from './profileSections.ts';
import type { Scheduler } from './scheduler.ts';
import type { SessionStore } from './sessions.ts';
import type { UserDataRegistry } from './userData.ts';
import type { WebListeners } from './web/listeners.ts';

/** Everything a module may use. `structure` is mandatory, so its services live here too. */
export interface ModuleContext {
  config: Config;
  db: Db;
  logger: Logger;
  router: InteractionRouter;
  scheduler: Scheduler;
  /** Routes for webhooks; the server listens only when a module registers one. */
  http: HttpServer;
  /** Web listeners (the staff panel on its own port), started after Discord is ready. */
  web: WebListeners;
  /** What changed, for the open panel tabs: AuditLog.record publishes here. */
  live: LiveBus;
  sessions: SessionStore;
  panels: PanelRegistry;
  audit: AuditLog;
  /** Every person the bot knows: Discord users are turned into identities here. */
  identities: IdentityRepo;
  managed: ManagedStore;
  actors: ActorService;
  setup: SetupService;
  alliances: AllianceRepo;
  /** What each module deletes when a user deletes their registration. */
  userData: UserDataRegistry;
  /** What the other modules add to /profile. */
  profileSections: ProfileSections;
  /** What the members module announces about a user's game accounts (gift codes on). */
  accountEvents: AccountEvents;
  /** What the modules tell the people of the portal. */
  notices: Notices;
  /** The AI features: their settings (Settings → AI of the panel) and their calls. */
  ai: AiServices;
  /** The credits of an installation hosted by the platform; null without PLATFORM_TOKEN. */
  credits: CreditsService | null;
  /** The metrics of GET /metrics (MONITOR_PORT): a module adds its own collectors here, named frostpact_*. */
  metrics: Registry;
  gateway: () => GuildGateway;
  guild: () => Guild;
}

export interface BotModule {
  name: string;
  /** Slash commands and commands of the message menu, registered on the server at startup. */
  commands: RESTPostAPIApplicationCommandsJSONBody[];
  /** Gateway intents the module needs on top of Guilds and GuildMembers (src/core/intents.ts). */
  intents?: readonly GatewayIntentBits[];
  /**
   * Partial structures the module needs. The bot keeps no message (src/core/discordCache.ts): a module that listens to
   * message or reaction events needs Partials.Message and Partials.Reaction, or discord.js drops the events of the
   * messages it does not have.
   */
  partials?: readonly Partials[];
  /** Registers handlers, panels and jobs. Runs before login. */
  register(ctx: ModuleContext): void;
  /** Runs once the guild is available, before slash commands are registered. */
  onReady?(ctx: ModuleContext): Promise<void>;
  /** Runs at shutdown, before the client closes: finishes what is in flight (the bridge sends its queued messages). */
  onStop?(ctx: ModuleContext): Promise<void>;
  /** Subscribes to Discord client events. Runs after register, before login; the start waits for it. */
  listen?(client: Client, ctx: ModuleContext): void | Promise<void>;
}
