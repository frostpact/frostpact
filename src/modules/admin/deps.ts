import type { KeyObject } from 'node:crypto';
import { resolve } from 'node:path';
import { allianceRolesOf, type ActorService } from '../../core/actor.ts';
import type { AuditLog } from '../../core/audit.ts';
import { giftcodeRedeemOn } from '../../core/config.ts';
import type { AiSettings } from '../../core/ai/settings.ts';
import type { Db } from '../../core/db/client.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { IdentityRepo } from '../../core/identity/identityRepo.ts';
import type { LiveBus } from '../../core/live.ts';
import type { Logger } from '../../core/logger.ts';
import type { ModuleContext } from '../../core/module.ts';
import type { SseHubOptions } from '../../core/web/sse.ts';
import { platformKey } from '../../core/web/platformToken.ts';
import { LoginLinks } from '../../core/web/loginLinks.ts';
import { WebSessionStore } from '../../core/web/sessions.ts';
import { AttendanceRepo } from '../events/attendanceRepo.ts';
import { AttendanceService } from '../events/attendanceService.ts';
import { createEventsDeps } from '../events/deps.ts';
import { EventService } from '../events/eventService.ts';
import { OccurrenceService } from '../events/occurrenceService.ts';
import { loadPresets } from '../events/presets.ts';
import type { EventPreset } from '../events/types.ts';
import { createGiftcodesDeps } from '../giftcodes/deps.ts';
import { GiftCodeService } from '../giftcodes/giftCodeService.ts';
import { MemberAddService } from '../members/addService.ts';
import { createMembersDeps } from '../members/deps.ts';
import { ManageService } from '../members/manageService.ts';
import type { MemberRepo } from '../members/memberRepo.ts';
import { ReviewService } from '../members/reviewService.ts';
import { AccountService } from '../members/accountService.ts';
import { bridgeServices } from '../bridge/services.ts';
import type { ChannelLinks } from '../bridge/links.ts';
import type { BridgeRepo } from '../bridge/repo.ts';
import { PortalAuth } from '../portal/auth/portalAuth.ts';
import { SilenceService } from '../portal/silence.ts';
import { DiscordLinkService } from '../portal/discordLink.ts';
import { PortalLinkService } from '../portal/links.ts';
import type { AllianceRepo } from '../structure/allianceRepo.ts';
import { AllianceService } from '../structure/allianceService.ts';
import { DonationsService } from '../structure/donations.ts';
import type { SetupService } from '../structure/setupService.ts';
import type { LoginMethod } from './auth/loginMethod.ts';
import type { AdminModules } from './read/me.ts';
import type { SettingsLimits } from './read/settings.ts';

/** The events services the panel acts through: the ones of /event and the wizard. */
export interface AdminEvents {
  service: EventService;
  attendance: AttendanceService;
  /** The catalog of event-presets.yaml, read at startup as the events module reads it. */
  presets: readonly EventPreset[];
}

/** The portal services the panel acts through. */
export interface AdminPortal {
  links: PortalLinkService;
  discord: DiscordLinkService;
  loginLinks: LoginLinks;
  sessions: WebSessionStore;
  /** The silence of a member without Discord. */
  silences: SilenceService;
  /** The rules of the portal for the panel sessions opened from it. */
  auth: PortalAuth;
}

/** The chat of the portal the panel links channels of. */
export interface AdminChat {
  links: ChannelLinks;
  repo: BridgeRepo;
}

/** Everything the admin app uses; the module, the integration tests and the end-to-end server build it. */
export interface AdminDeps {
  db: Db;
  logger: Logger;
  gateway: () => GuildGateway;
  actors: ActorService;
  /** The people the panel names: members, approvers, authors of the log. */
  identities: IdentityRepo;
  alliances: AllianceRepo;
  members: MemberRepo;
  /** The members services the panel acts through: the same as /member and the review card. */
  manage: ManageService;
  review: ReviewService;
  add: MemberAddService;
  /** Null when the events module is off: its routes answer 404 `This part of the bot is turned off.` */
  events: AdminEvents | null;
  /** Null when the portal module is off: its routes answer 404 `This part of the bot is turned off.` */
  portal: AdminPortal | null;
  /** Null when the bridge module is off: the portal channels routes answer 404 `This part of the bot is turned off.` */
  chat: AdminChat | null;
  /** The service of /giftcode; null when the giftcodes module is off. */
  giftcodes: GiftCodeService | null;
  /** The services of /alliance and of Edit donations: they share the setup run of /setup apply. */
  allianceService: AllianceService;
  donations: DonationsService;
  /** The settings of the AI features (Settings → AI), shared with the translations. */
  aiSettings: AiSettings;
  /** The numbers of the configuration that Settings shows. */
  limits: SettingsLimits;
  /** The log of the bot: the panel writes in it only the rows of its exports (the members export, the attendance export, `notify: false`). */
  audit: AuditLog;
  setup: SetupService;
  sessions: WebSessionStore;
  live: LiveBus;
  /** ADMIN_PUBLIC_URL, the public address of the panel (an origin, or an origin and a path): the Origin every change must come from is derived from it. */
  publicUrl: string;
  /** BRAND_NAME: the title and the meta of admin.html. */
  brand: string;
  modules: AdminModules;
  /** PORTAL_PUBLIC_URL, the origin of the portal: the panel links its chat. Null when the portal module is off. */
  portalPublicUrl: string | null;
  /**
   * The platform that signs who signed in: then the panel takes only its identities, one per request, and keeps no
   * session of its own. Null: the sign-in methods of the panel.
   */
  platform: { key: KeyObject; url: string } | null;
  /** The ways to sign in; production: DiscordLogin only. Empty in platform mode. */
  loginMethods: readonly LoginMethod[];
  /** The brand folder with the icons of the installation (config/brand); null: the icons of the build only. */
  brandDir: string | null;
  /** The build of web/; null: no static files (development with Vite, integration tests). */
  webRoot: string | null;
  /** False until the Discord gateway is ready: the API answers 503 starting. */
  ready: () => boolean;
  now: () => Date;
  /** Shorter stream timings for the tests; the bot uses the defaults of SseHub. */
  sse?: Partial<Pick<SseHubOptions, 'pingMs' | 'recheckMs' | 'batchMs'>>;
  /** Sign-in requests a minute per IP; only the end-to-end server, which signs in dozens of times, raises it. */
  signInsPerMinute?: number;
  /** Single marks of attendance a minute per session (MARKS_PER_MINUTE); the tests lower it to reach the limit. */
  marksPerMinute?: number;
  /**
   * How long a read of the server members is kept (MemberDirectory, 60 s); only the end-to-end server sets 0: its reset
   * between two stories gives names and roles back to the seed, which a read kept for a minute would hide.
   */
  directoryRefreshMs?: number;
}

/** The parts of the admin app from the module context; every part is stateless or shared with the bot. */
export function createAdminDeps(ctx: ModuleContext, loginMethods: readonly LoginMethod[]): AdminDeps {
  const publicUrl = ctx.config.adminPublicUrl;
  if (publicUrl === undefined) throw new Error('The admin module needs ADMIN_PUBLIC_URL');
  const enabled = ctx.config.enabledModules;
  // Built as tickets and giftcodes build them: every part is stateless.
  const members = createMembersDeps(ctx);
  // The services of the events module, built as it builds them; it alone registers the jobs of the occurrences.
  let events: AdminEvents | null = null;
  if (enabled.includes('events')) {
    const eventsDeps = createEventsDeps(ctx);
    events = {
      service: new EventService(eventsDeps, new OccurrenceService(eventsDeps)),
      attendance: new AttendanceService(eventsDeps, new AttendanceRepo(ctx.db)),
      presets: loadPresets(ctx.config.configDir),
    };
  }
  // The gift code service as the giftcodes module builds it; that module alone registers the queue and the source.
  const giftcodes = enabled.includes('giftcodes') ? new GiftCodeService(createGiftcodesDeps(ctx)) : null;
  // The portal services as the portal module builds them; the web sessions are shared with the panel.
  const sessions = new WebSessionStore(ctx.db);
  let portal: AdminPortal | null = null;
  if (enabled.includes('portal')) {
    const portalUrl = ctx.config.portalPublicUrl;
    if (portalUrl === undefined) throw new Error('The portal module needs PORTAL_PUBLIC_URL');
    const loginLinks = new LoginLinks(ctx.db);
    portal = {
      links: new PortalLinkService({
        links: loginLinks,
        audit: ctx.audit,
        publicUrl: portalUrl,
        open: ctx.config.portalOpen,
      }),
      discord: new DiscordLinkService({
        requests: members.linkRequests,
        identities: ctx.identities,
        members: members.repo,
        accounts: new AccountService(members),
        audit: ctx.audit,
        gateway: ctx.gateway,
        notices: ctx.notices,
        logger: ctx.logger,
      }),
      loginLinks,
      sessions,
      silences: new SilenceService({
        db: ctx.db,
        audit: ctx.audit,
        identities: ctx.identities,
        members: members.repo,
        notices: ctx.notices,
        logger: ctx.logger,
      }),
      auth: new PortalAuth({
        identities: ctx.identities,
        members: members.repo,
        gateway: ctx.gateway,
        actors: ctx.actors,
        allianceRoles: async () => allianceRolesOf(await ctx.managed.list()),
        open: ctx.config.portalOpen,
      }),
    };
  }
  const chat: AdminChat | null = enabled.includes('bridge')
    ? { links: bridgeServices(ctx).links, repo: bridgeServices(ctx).repo }
    : null;
  return {
    db: ctx.db,
    logger: ctx.logger,
    gateway: ctx.gateway,
    actors: ctx.actors,
    identities: ctx.identities,
    alliances: ctx.alliances,
    members: members.repo,
    manage: new ManageService(members),
    review: new ReviewService(members),
    // The previews of Add member live in the SessionStore of the forms, owned by the staff member.
    add: new MemberAddService(members, ctx.sessions),
    events,
    portal,
    chat,
    giftcodes,
    // As structure/index.ts builds them: on ctx.setup, so a panel add or archive waits for a setup run.
    allianceService: new AllianceService({
      repo: ctx.alliances,
      setup: ctx.setup,
      audit: ctx.audit,
      gateway: ctx.gateway,
      managed: ctx.managed,
    }),
    donations: new DonationsService({ db: ctx.db, audit: ctx.audit, setup: ctx.setup }),
    aiSettings: ctx.ai.settings,
    limits: {
      backfillDays: ctx.config.giftcodeBackfillDays,
      maxFarmAccounts: ctx.config.maxFarmAccounts,
    },
    audit: ctx.audit,
    setup: ctx.setup,
    sessions,
    live: ctx.live,
    publicUrl,
    brand: ctx.config.brandName,
    modules: {
      events: enabled.includes('events'),
      giftcodes: enabled.includes('giftcodes'),
      giftcodeRedeem: giftcodeRedeemOn(ctx.config),
      donations: enabled.includes('donations'),
      portal: enabled.includes('portal'),
      chat: enabled.includes('bridge'),
      // Settings → AI and AI usage, for the translations and the writing help.
      ai: enabled.includes('translate') || enabled.includes('writing'),
    },
    portalPublicUrl: enabled.includes('portal') ? (ctx.config.portalPublicUrl ?? null) : null,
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
