import type { KeyObject } from 'node:crypto';
import { resolve } from 'node:path';
import { allianceRolesOf, type ActorService, type AllianceRoleRef } from '../../core/actor.ts';
import type { AuditLog } from '../../core/audit.ts';
import { giftcodeRedeemOn } from '../../core/config.ts';
import type { Db } from '../../core/db/client.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { IdentityRepo } from '../../core/identity/identityRepo.ts';
import type { LiveBus } from '../../core/live.ts';
import type { Logger } from '../../core/logger.ts';
import type { ModuleContext } from '../../core/module.ts';
import type { Notices } from '../../core/notices.ts';
import type { SseHubOptions } from '../../core/web/sse.ts';
import { platformKey } from '../../core/web/platformToken.ts';
import { LoginLinks } from '../../core/web/loginLinks.ts';
import { deriveKey } from '../../core/web/cookies.ts';
import { WebSessionStore } from '../../core/web/sessions.ts';
import type { LoginMethod } from '../admin/auth/loginMethod.ts';
import { createEventsDeps } from '../events/deps.ts';
import { OccurrenceService } from '../events/occurrenceService.ts';
import { RsvpService } from '../events/rsvpService.ts';
import { bridgeServices, type BridgeServices } from '../bridge/services.ts';
import { createMembersDeps } from '../members/deps.ts';
import type { MemberRepo } from '../members/memberRepo.ts';
import { AccountService } from '../members/accountService.ts';
import { RegistrationService } from '../members/registrationService.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { AllianceRepo } from '../structure/allianceRepo.ts';
import { createSuggestionsDeps } from '../suggestions/deps.ts';
import type { SuggestionRepo } from '../suggestions/suggestionRepo.ts';
import { SuggestionService } from '../suggestions/suggestionService.ts';
import { CloseService } from '../tickets/closeService.ts';
import { createTicketsDeps } from '../tickets/deps.ts';
import type { TicketParticipants } from '../tickets/participants.ts';
import type { TicketRepo } from '../tickets/ticketRepo.ts';
import { TicketService } from '../tickets/ticketService.ts';
import { translateParts } from '../translate/shared.ts';
import type { TranslateService } from '../translate/translateService.ts';
import { writingParts } from '../writing/shared.ts';
import type { WritingService } from '../writing/writingService.ts';
import { admission } from './auth/portalAuth.ts';
import type { PortalEnv } from './auth/session.ts';
import { PortalLinkService } from './links.ts';
import { PortalPrefs } from './prefs.ts';
import { PushService } from './push/push.ts';
import { portalPushSender } from './push/sender.ts';
import { SilenceService } from './silence.ts';

/** The info of deriveKey for the tokens of the people search. */
const PICKS_KEY_INFO = 'portal-person-pick';

/** Everything the portal app uses; the module, the integration tests and the end-to-end server build it. */
export interface PortalDeps {
  db: Db;
  logger: Logger;
  gateway: () => GuildGateway;
  actors: ActorService;
  identities: IdentityRepo;
  members: MemberRepo;
  /** The registration of the Discord flow, used from the portal with no Discord. */
  registration: RegistrationService;
  /** What a member does with their own registration; the link to Discord applies roles and nickname through it. */
  accounts: AccountService;
  alliances: AllianceRepo;
  /** The choices of the people (language). */
  prefs: PortalPrefs;
  allianceRoles: () => Promise<AllianceRoleRef[]>;
  sessions: WebSessionStore;
  audit: AuditLog;
  /** The silence of who has no Discord. */
  silences: SilenceService;
  /** The personal links. */
  links: LoginLinks;
  /** Creates a personal link and audits it: /portal, the staff and the add without Discord use it. */
  linkService: PortalLinkService;
  /** PORTAL_PUBLIC_URL: the Origin of every change, the base of the links. */
  publicUrl: string;
  /** BRAND_NAME: the pages, the manifest and the calendar of the portal. */
  brand: string;
  /** ADMIN_PUBLIC_URL: the staff panel (the portal needs the admin module); where the staff push leads. */
  adminUrl: string;
  /** PORTAL_OPEN. */
  open: boolean;
  /** giftcodes: automatic redemption runs (module on and GIFTCODE_SIGN_KEY); else no gift code pages. */
  modules: { giftcodes: boolean };
  /** The answers of the events route (the events module); null without it: the events route answers 404 and the portal shows no Events. */
  events: { rsvp: RsvpService } | null;
  /** The tickets; null without the tickets module: the tickets route answers 404 and the portal shows no Tickets. */
  tickets: PortalTicketsParts | null;
  /** The suggestions; null without the suggestions module. */
  suggestions: PortalSuggestionsParts | null;
  /** What the modules tell the portal; startPortalListeners listens. */
  notices: Notices;
  /** The pushes of the portal. */
  push: PushService;
  /** Who may get pushes and calendar events now. */
  admitted: (identityId: IdentityId) => Promise<boolean>;
  /** The chat of the portal (the bridge module); null without it: the portal has no chat. */
  chat: BridgeServices | null;
  /** Translate for the messages of the chat; null without the translate module: the translate route answers 404. */
  translate: TranslateService | null;
  /** The writing help (module writing), or null when it is off. */
  writing: WritingService | null;
  /** What the bot changed and what the chat publishes: the stream listens to it. */
  live: LiveBus;
  /** Shorter stream timings for the tests; the bot uses the defaults of SseHub. */
  sse?: Partial<Pick<SseHubOptions, 'pingMs' | 'recheckMs' | 'batchMs' | 'maxQueued'>>;
  /** The server: the links of the messages a reply quotes. */
  guildId: string;
  /** Image uploads a person may make in an hour; only the tests change it. */
  uploadsPerHour?: number;
  /** The posts a person may make in an hour (default 10; the tests change it). */
  postsPerHour?: number;
  /** Messages a person may send in ten seconds; only the tests change it. */
  messagesPerTenSeconds?: number;
  /** GIFTCODE_BACKFILL_DAYS: how far back the gift codes of the member go. */
  backfillDays: number;
  /** MAX_FARM_ACCOUNTS. */
  maxFarmAccounts: number;
  /**
   * The platform that signs who signed in: then the portal signs in with its codes (PlatformLogin) and the hand-off to
   * the panel goes straight to its address. Null: the sign-in methods of the portal.
   */
  platform: { key: KeyObject; url: string } | null;
  /** The ways to sign in; production: DiscordLogin, or PlatformLogin in platform mode. */
  loginMethods: readonly LoginMethod<PortalEnv>[];
  /** The brand folder with the icons of the installation (config/brand); null: the icons of the build only. */
  brandDir: string | null;
  /** The build of web/; null: no static files (development with Vite, integration tests). */
  webRoot: string | null;
  /** False until the Discord gateway is ready: the API answers 503 starting. */
  ready: () => boolean;
  now: () => Date;
  /** Sign-in requests a minute per IP; only the end-to-end server, which signs in dozens of times, raises it. */
  signInsPerMinute?: number;
  /** Requests a minute per IP for the personal link; only the end-to-end server, which signs in dozens of times, raises it. */
  linksPerMinute?: number;
  /** Requests an hour per IP for the lookup route and the register route; only the end-to-end server raises it. */
  registrationsPerHour?: number;
  /** deriveKey(DISCORD_CLIENT_SECRET, 'portal-person-pick'): seals the tokens of the people search. */
  picksKey: Buffer;
  /** Searches of the people a minute per session; only the tests change it. */
  peoplePerMinute?: number;
  /** Requests a minute per IP of /cal; only the end-to-end server raises it. */
  calendarPerMinute?: number;
}

/** The answers of the events route with the services of the events module: stateless, and only that module registers the jobs. */
function portalEvents(ctx: ModuleContext): PortalDeps['events'] {
  if (!ctx.config.enabledModules.includes('events')) return null;
  const events = createEventsDeps(ctx);
  return { rsvp: new RsvpService(events, new OccurrenceService(events)) };
}

/** The services of the tickets as the tickets module builds them: stateless; that module alone registers the jobs. */
export interface PortalTicketsParts {
  service: TicketService;
  close: CloseService;
  participants: TicketParticipants;
  repo: TicketRepo;
}

/** The suggestions service and where its forum is. */
export interface PortalSuggestionsParts {
  service: SuggestionService;
  repo: SuggestionRepo;
  /** #suggestions; null until /setup apply made it. */
  forumId: () => Promise<string | null>;
}

function portalTickets(ctx: ModuleContext): PortalTicketsParts | null {
  if (!ctx.config.enabledModules.includes('tickets')) return null;
  const deps = createTicketsDeps(ctx);
  const service = new TicketService(deps);
  return {
    service,
    close: new CloseService(deps, service),
    participants: deps.participants,
    repo: deps.repo,
  };
}

function portalSuggestions(ctx: ModuleContext): PortalSuggestionsParts | null {
  if (!ctx.config.enabledModules.includes('suggestions')) return null;
  const deps = createSuggestionsDeps(ctx);
  return {
    service: new SuggestionService(deps),
    repo: deps.repo,
    forumId: () => ctx.setup.channelId('suggestions', null),
  };
}

/** The parts of the portal app from the module context; every part is stateless or shared with the bot. */
export function createPortalDeps(
  ctx: ModuleContext,
  loginMethods: readonly LoginMethod<PortalEnv>[],
): PortalDeps {
  const publicUrl = ctx.config.portalPublicUrl;
  if (publicUrl === undefined) throw new Error('The portal module needs PORTAL_PUBLIC_URL');
  const secret = ctx.config.discordClientSecret;
  if (secret === undefined) throw new Error('The portal module needs DISCORD_CLIENT_SECRET');
  const adminUrl = ctx.config.adminPublicUrl;
  if (adminUrl === undefined) throw new Error('The portal module needs ADMIN_PUBLIC_URL');
  const enabled = ctx.config.enabledModules;
  const links = new LoginLinks(ctx.db);
  const open = ctx.config.portalOpen;
  const membersDeps = createMembersDeps(ctx);
  const admitted = admission(open, { identities: ctx.identities, gateway: ctx.gateway, actors: ctx.actors });
  const sender = portalPushSender(ctx.config.vapid, publicUrl, ctx.logger);
  return {
    db: ctx.db,
    logger: ctx.logger,
    gateway: ctx.gateway,
    actors: ctx.actors,
    identities: ctx.identities,
    members: membersDeps.repo,
    registration: new RegistrationService(membersDeps),
    accounts: new AccountService(membersDeps),
    alliances: ctx.alliances,
    prefs: new PortalPrefs(ctx.db),
    allianceRoles: async () => allianceRolesOf(await ctx.managed.list()),
    sessions: new WebSessionStore(ctx.db),
    audit: ctx.audit,
    silences: new SilenceService({
      db: ctx.db,
      audit: ctx.audit,
      identities: ctx.identities,
      members: membersDeps.repo,
      notices: ctx.notices,
      logger: ctx.logger,
    }),
    links,
    linkService: new PortalLinkService({ links, audit: ctx.audit, publicUrl, open }),
    publicUrl,
    brand: ctx.config.brandName,
    adminUrl,
    picksKey: deriveKey(secret, PICKS_KEY_INFO),
    open,
    admitted,
    push: new PushService({
      db: ctx.db,
      sender,
      publicKey: ctx.config.vapid?.publicKey ?? null,
      admitted,
      logger: ctx.logger,
      now: () => new Date(),
    }),
    notices: ctx.notices,
    modules: { giftcodes: giftcodeRedeemOn(ctx.config) },
    events: portalEvents(ctx),
    tickets: portalTickets(ctx),
    suggestions: portalSuggestions(ctx),
    chat: enabled.includes('bridge') ? bridgeServices(ctx) : null,
    translate: enabled.includes('translate') ? translateParts(ctx).service : null,
    writing: enabled.includes('writing') ? writingParts(ctx).service : null,
    live: ctx.live,
    guildId: ctx.config.guildId,
    backfillDays: ctx.config.giftcodeBackfillDays,
    maxFarmAccounts: ctx.config.maxFarmAccounts,
    platform:
      ctx.config.platformPublicKey !== undefined && ctx.config.platformUrl !== undefined
        ? { key: platformKey(ctx.config.platformPublicKey), url: ctx.config.platformUrl }
        : null,
    loginMethods,
    brandDir: resolve(ctx.config.configDir, 'brand'),
    webRoot: resolve('web/dist'),
    ready: () => {
      try {
        ctx.gateway();
        return true;
      } catch {
        return false;
      }
    },
    now: () => new Date(),
  };
}
