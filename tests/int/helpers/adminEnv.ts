import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IdentityLinkRequests } from '../../../src/core/identity/linkRequests.ts';
import type { GiftCodeRedeemer } from '../../../src/adapters/giftCodes.ts';
import type { PlayerDataProvider } from '../../../src/adapters/playerData.ts';
import { createAiServices, registerAiHousekeeping } from '../../../src/core/ai/services.ts';
import { TRANSLATE_TEST_DEFAULTS } from './aiEnv.ts';
import { AccountEvents } from '../../../src/core/accountEvents.ts';
import { Notices } from '../../../src/core/notices.ts';
import { ActorService, allianceRolesOf } from '../../../src/core/actor.ts';
import { AuditLog } from '../../../src/core/audit.ts';
import type { Db } from '../../../src/core/db/client.ts';
import { LiveBus } from '../../../src/core/live.ts';
import type { Rank } from '../../../src/core/permissions.ts';
import { ProfileSections } from '../../../src/core/profileSections.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import { SessionStore } from '../../../src/core/sessions.ts';
import { UserDataRegistry } from '../../../src/core/userData.ts';
import { ADMIN_SESSION_COOKIE, deriveKey } from '../../../src/core/web/cookies.ts';
import { LoginLinks } from '../../../src/core/web/loginLinks.ts';
import { WebSessionStore } from '../../../src/core/web/sessions.ts';
import { ensureMediaDirs } from '../../../src/modules/bridge/files.ts';
import { createBridgeServices } from '../../../src/modules/bridge/services.ts';
import { createAdminApp } from '../../../src/modules/admin/app.ts';
import type { LoginMethod } from '../../../src/modules/admin/auth/loginMethod.ts';
import type { AdminDeps } from '../../../src/modules/admin/deps.ts';
import { AttendanceRepo } from '../../../src/modules/events/attendanceRepo.ts';
import { AttendanceService } from '../../../src/modules/events/attendanceService.ts';
import type { EventsDeps } from '../../../src/modules/events/deps.ts';
import { EventRepo } from '../../../src/modules/events/eventRepo.ts';
import { EventService } from '../../../src/modules/events/eventService.ts';
import { OccurrenceService, registerOccurrenceJobs } from '../../../src/modules/events/occurrenceService.ts';
import { loadPresets } from '../../../src/modules/events/presets.ts';
import type { GiftcodesDeps } from '../../../src/modules/giftcodes/deps.ts';
import { GiftCodeRepo } from '../../../src/modules/giftcodes/giftCodeRepo.ts';
import { GiftCodeService } from '../../../src/modules/giftcodes/giftCodeService.ts';
import { AccountService } from '../../../src/modules/members/accountService.ts';
import { MemberAddService } from '../../../src/modules/members/addService.ts';
import { portalSessionsOf, type MembersDeps } from '../../../src/modules/members/deps.ts';
import { ManageService } from '../../../src/modules/members/manageService.ts';
import { MemberRepo } from '../../../src/modules/members/memberRepo.ts';
import { ReviewService } from '../../../src/modules/members/reviewService.ts';
import { RoleSync } from '../../../src/modules/members/roleSync.ts';
import { DiscordLinkService } from '../../../src/modules/portal/discordLink.ts';
import { SilenceService } from '../../../src/modules/portal/silence.ts';
import { PortalAuth } from '../../../src/modules/portal/auth/portalAuth.ts';
import { PortalLinkService } from '../../../src/modules/portal/links.ts';
import { AllianceService } from '../../../src/modules/structure/allianceService.ts';
import { DonationsService } from '../../../src/modules/structure/donations.ts';
import type { AccountData, MemberRow } from '../../../src/modules/members/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { FakeCdn } from '../../fakes/fakeCdn.ts';
import { FakeCodeSource, FakeRedeemer } from '../../fakes/fakeGiftCodes.ts';
import { FakePlayerData } from '../../fakes/fakePlayerData.ts';
import { personOf, testIdentity } from '../../helpers/people.ts';
import { structureEnv } from './structureEnv.ts';

/**
 * Removes a folder when the test that made it ends. Outside a test (the end-to-end server, a hook) vitest is not there or
 * refuses, and the folder stays in os.tmpdir().
 */
async function removeWhenTestEnds(dir: string): Promise<void> {
  try {
    const { onTestFinished } = await import('vitest');
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  } catch {
    // not inside a test
  }
}

export const ORIGIN = 'https://admin.example.org';
export const NOW = new Date('2026-11-24T15:00:00Z');

/** The staff of the demo: Discord ids, names and roles. */
export const PERSONAS = {
  root: { id: '200000000000000001', name: 'Root', username: 'root' },
  vik: { id: '200000000000000002', name: 'Vik', username: 'vik' },
  dax: { id: '200000000000000003', name: 'Dax', username: 'dax' },
  mira: { id: '200000000000000004', name: 'Mira', username: 'mira' },
} as const;
export type Persona = keyof typeof PERSONAS;

export interface AdminEnvOptions<P extends PlayerDataProvider> {
  /** The name of the installation (BRAND_NAME); default Frostpact. */
  brand?: string;
  /** The player lookup of the members services; default a FakePlayerData (the end-to-end server has its own). */
  provider?: P;
  /** The game of the gift codes; default a FakeRedeemer that answers success (the end-to-end server has its own). */
  redeemer?: GiftCodeRedeemer;
  /** How often the scheduler looks for due jobs once started (the end-to-end server runs it; the tests tick it). */
  pollMs?: number;
  /** The portal module: on and open by default; null turns it off (the routes answer 404). */
  portal?: { open: boolean } | null;
  /** The base of the personal links the panel hands out; default PORTAL_URL (the end-to-end server serves its own). */
  portalUrl?: string;
  /** The services of the chat of the portal (the bridge module) with a fake CDN and a media folder in os.tmpdir(); default true. */
  chat?: boolean;
}

/** The base of the personal links the panel hands out. */
export const PORTAL_URL = 'https://portal.test';

/**
 * structureEnv with ELM (main) and OAK (sister), the four staff personas in the fake server and the admin app on
 * the real services, requests through app.request().
 */
export async function adminEnv<P extends PlayerDataProvider = FakePlayerData>(
  db: Db,
  over: Partial<AdminDeps> = {},
  opts: AdminEnvOptions<P> = {},
) {
  const e = await structureEnv(db, {
    alliances: [
      { tag: 'ELM', kind: 'main' },
      { tag: 'OAK', kind: 'sister' },
    ],
  });
  const [elm, oak] = e.created;
  if (!elm || !oak) throw new Error('adminEnv needs two alliances');
  const role = async (key: string, allianceId: number | null) =>
    (await e.setup.roleId(key, allianceId)) ?? '';
  e.gw.addMember(PERSONAS.root.id, { displayName: 'Root', username: 'root', administrator: true });
  e.gw.addMember(PERSONAS.vik.id, {
    displayName: 'Vik',
    username: 'vik',
    roleIds: [await role('member', elm.id), await role('r5', elm.id)],
  });
  e.gw.addMember(PERSONAS.dax.id, {
    displayName: 'Dax',
    username: 'dax',
    roleIds: [await role('member', elm.id), await role('r4', elm.id)],
  });
  e.gw.addMember(PERSONAS.mira.id, {
    displayName: 'Mira',
    username: 'mira',
    roleIds: [await role('member', oak.id), await role('r4', oak.id)],
  });
  const clock = { now: NOW };
  const live = new LiveBus(e.logger);
  const notices = new Notices();
  const sessions = new WebSessionStore(db);
  const actors = new ActorService(
    e.managed,
    'admin',
    async () => new Set((await e.repo.listActive()).map((a) => a.id)),
    e.identities,
  );
  const loginMethods: LoginMethod[] = [];
  const portalOpts = opts.portal === undefined ? { open: true } : opts.portal;
  const modules = over.modules ?? {
    events: true,
    giftcodes: true,
    giftcodeRedeem: true,
    donations: false,
    portal: portalOpts !== null,
    chat: opts.chat ?? true,
    ai: true,
  };
  // The members services as the module builds them: their audit rows reach the live bus, #bot-log is `posted`.
  const audit = new AuditLog(db, async (text) => void e.posted.push(text), e.logger, live, e.identities);
  const members = new MemberRepo(db);
  const roles = new RoleSync({ managed: e.managed, gateway: () => e.gw });
  // Edit donations redraws the #donations panel of the setup (the test header of structureEnv).
  const donations = new DonationsService({ db, audit, setup: e.setup });
  const provider = (opts.provider ?? new FakePlayerData()) as P;
  const membersDeps: MembersDeps = {
    repo: members,
    alliances: e.repo,
    setup: e.setup,
    gateway: () => e.gw,
    roles,
    audit,
    identities: e.identities,
    linkRequests: new IdentityLinkRequests(db),
    portal: portalOpts,
    portalSessions: portalSessionsOf(sessions),
    scheduler: new Scheduler(db, e.logger, opts.pollMs === undefined ? {} : { pollMs: opts.pollMs }),
    provider,
    logger: e.logger,
    guildId: 'guild-1',
    maxFarmAccounts: 5,
    giftcodes: modules.giftcodeRedeem,
    userData: new UserDataRegistry(),
    profileSections: new ProfileSections(),
    accountEvents: new AccountEvents(),
    notices,
  };
  // The AI parts as the bot builds them: the translations registered, the purge and the eraser of Delete my data.
  const ai = createAiServices({ db, audit, logger: e.logger, now: () => clock.now });
  ai.settings.register('translate', TRANSLATE_TEST_DEFAULTS);
  registerAiHousekeeping({
    scheduler: membersDeps.scheduler,
    userData: membersDeps.userData,
    ledger: ai.ledger,
    logger: e.logger,
  });
  const forms = new SessionStore(db);
  // The events services as the module builds them, on the scheduler of the tests: run(at) posts and closes.
  const eventRepo = new EventRepo(db);
  const eventsDeps: EventsDeps = {
    repo: eventRepo,
    alliances: e.repo,
    setup: e.setup,
    gateway: () => e.gw,
    audit,
    scheduler: membersDeps.scheduler,
    logger: e.logger,
    notices,
    guildId: 'guild-1',
  };
  const occurrences = new OccurrenceService(eventsDeps);
  registerOccurrenceJobs(membersDeps.scheduler, occurrences);
  // The gift code services as the module builds them, on a fake game and source; the tests run the queue themselves.
  const giftDeps: GiftcodesDeps = {
    repo: new GiftCodeRepo(db),
    redeemer: opts.redeemer ?? new FakeRedeemer(),
    source: new FakeCodeSource(),
    accounts: new AccountService(membersDeps),
    setup: e.setup,
    gateway: () => e.gw,
    audit,
    identities: e.identities,
    scheduler: membersDeps.scheduler,
    logger: e.logger,
    canaryFid: undefined,
    delayMs: 0,
    backfillDays: 14,
    // The time of the app (the end-to-end server gives the real one); the tests run the queue without waiting.
    clock: () => (over.now ?? (() => clock.now))(),
    sleep: async () => {},
    random: () => 0,
  };
  // The portal services as the module builds them.
  const loginLinks = new LoginLinks(db);
  const portal: AdminDeps['portal'] =
    portalOpts === null
      ? null
      : {
          links: new PortalLinkService({
            links: loginLinks,
            audit,
            publicUrl: opts.portalUrl ?? PORTAL_URL,
            open: portalOpts.open,
          }),
          discord: new DiscordLinkService({
            requests: membersDeps.linkRequests,
            identities: e.identities,
            members,
            accounts: new AccountService(membersDeps),
            audit,
            gateway: () => e.gw,
            notices,
            logger: e.logger,
          }),
          loginLinks,
          sessions,
          silences: new SilenceService({
            db,
            audit,
            identities: e.identities,
            members,
            notices,
            logger: e.logger,
          }),
          auth: new PortalAuth({
            identities: e.identities,
            members,
            gateway: () => e.gw,
            actors,
            allianceRoles: async () => allianceRolesOf(await e.managed.list()),
            open: portalOpts.open,
          }),
        };
  // The chat of the portal as the bridge module builds it, on a fake CDN and a media folder of its own.
  const sleeps: number[] = [];
  const cdn = new FakeCdn();
  const chat = opts.chat ?? true;
  const mediaDir = chat ? mkdtempSync(join(tmpdir(), 'test-media-')) : '';
  if (chat) await removeWhenTestEnds(mediaDir);
  if (chat) ensureMediaDirs(mediaDir);
  const bridge = chat
    ? createBridgeServices({
        db,
        logger: e.logger,
        gateway: () => e.gw,
        identities: e.identities,
        members,
        allianceRoles: async () => allianceRolesOf(await e.managed.list()),
        audit,
        live,
        scheduler: membersDeps.scheduler,
        guildId: 'guild-1',
        brand: opts.brand ?? 'Frostpact',
        webhookKey: deriveKey('test-secret', 'bridge-webhook'),
        mediaDir,
        mediaCacheBytes: 64 * 1024 * 1024,
        avatar: async () => null,
        fetch: cdn.fetch,
        sleep: async (ms) => void sleeps.push(ms),
        now: () => clock.now,
      })
    : null;
  const deps: AdminDeps = {
    db,
    logger: e.logger,
    gateway: () => e.gw,
    actors,
    identities: e.identities,
    alliances: e.repo,
    members,
    manage: new ManageService(membersDeps),
    review: new ReviewService(membersDeps),
    add: new MemberAddService(membersDeps, forms),
    portal,
    chat: bridge ? { links: bridge.links, repo: bridge.repo } : null,
    events: {
      service: new EventService(eventsDeps, occurrences),
      attendance: new AttendanceService(eventsDeps, new AttendanceRepo(db)),
      presets: loadPresets('config'),
    },
    giftcodes: modules.giftcodes ? new GiftCodeService(giftDeps) : null,
    allianceService: new AllianceService({
      repo: e.repo,
      setup: e.setup,
      audit,
      gateway: () => e.gw,
      managed: e.managed,
    }),
    donations,
    aiSettings: ai.settings,
    credits: null,
    limits: { backfillDays: giftDeps.backfillDays, maxFarmAccounts: membersDeps.maxFarmAccounts },
    audit,
    setup: e.setup,
    sessions,
    live,
    publicUrl: ORIGIN,
    brand: opts.brand ?? 'Frostpact',
    modules,
    portalPublicUrl: portalOpts === null ? null : (opts.portalUrl ?? PORTAL_URL),
    platform: null,
    loginMethods,
    brandDir: null,
    webRoot: null,
    ready: () => true,
    now: () => clock.now,
    ...over,
  };
  const { app, closeStreams } = createAdminApp(deps);
  /** A session of the persona straight in web_sessions; returns the Cookie header (no fake sign-in route). */
  const signIn = async (persona: Persona, at: Date = clock.now): Promise<string> =>
    `${ADMIN_SESSION_COOKIE}=${await sessions.create('admin', { kind: 'discord', id: PERSONAS[persona].id }, at)}`;
  /** A GET as the persona (or without a session when null). */
  const get = async (path: string, cookie: string | null) =>
    app.request(path, { headers: cookie === null ? {} : { cookie } });
  /** A change with the headers of the panel. */
  const send = async (method: string, path: string, cookie: string | null, body: unknown = {}) =>
    app.request(path, {
      method,
      body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json',
        'X-Admin': '1',
        Origin: ORIGIN,
        ...(cookie === null ? {} : { cookie }),
      },
    });
  /**
   * An approved member straight in the database, in the server with the roles of the rank. `name` is the fake
   * snowflake of the FakeGateway (personOf); Vik approved them.
   */
  const approved = async (
    name: string,
    allianceId: number,
    rank: Rank,
    fid: string,
    data: Partial<AccountData> = {},
    at: Date = clock.now,
  ): Promise<MemberRow> => {
    const p = personOf(name);
    await members.submitRequest(p.id, allianceId, lookedUp(fid, data), at);
    const row = await members.approve(p.id, rank, testIdentity(PERSONAS.vik.id), at);
    if (!row) throw new Error(`could not approve ${name}`);
    if (!e.gw.members.has(name)) e.gw.addMember(name, { displayName: data.nickname ?? name });
    await roles.apply(name, row);
    return row;
  };
  /** A request waiting with its card in #{tag}-staff; the user (`name`, as approved) is in the server as Guest. */
  const request = async (
    name: string,
    allianceId: number,
    fid: string,
    data: Partial<AccountData> = {},
    at: Date = clock.now,
  ): Promise<string> => {
    const p = personOf(name);
    await members.submitRequest(p.id, allianceId, lookedUp(fid, data), at);
    const staff = (await e.setup.channelId('staff', allianceId)) ?? '';
    const card = await e.gw.sendMessage(staff, { content: 'card', allowedMentions: { parse: [] } });
    await members.setReviewMessage(p.id, card);
    if (!e.gw.members.has(name)) {
      e.gw.addMember(name, { displayName: data.nickname ?? name, roleIds: [await role('guest', null)] });
    }
    return card;
  };
  return {
    ...e,
    elm,
    oak,
    role,
    clock,
    live,
    notices,
    sessions,
    actors,
    deps,
    app,
    closeStreams,
    signIn,
    get,
    send,
    audit,
    ai,
    members,
    roles,
    provider,
    membersDeps,
    forms,
    approved,
    request,
    bridge,
    cdn,
    sleeps,
    mediaDir,
    eventRepo,
    eventsDeps,
    occurrences,
    giftDeps,
    scheduler: membersDeps.scheduler,
    /** Runs every job due at `at`, including the ones those jobs queue for the same time. */
    async run(at: Date): Promise<void> {
      for (let i = 0; i < 20; i++) if ((await membersDeps.scheduler.tick(at)) === 0) return;
      throw new Error('jobs keep coming');
    },
  };
}

/** The value of a cookie in the Set-Cookie headers of an answer, with its attributes; null when not set. */
export function setCookie(res: Response, name: string): string | null {
  return res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? null;
}
