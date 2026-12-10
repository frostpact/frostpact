import pino from 'pino';
import { createDb, runMigrations } from '../../src/core/db/client.ts';
import { WebListeners } from '../../src/core/web/listeners.ts';
import { platformKey } from '../../src/core/web/platformToken.ts';
import { allianceRolesOf } from '../../src/core/actor.ts';
import { createAdminApp } from '../../src/modules/admin/app.ts';
import { createPortalApp } from '../../src/modules/portal/app.ts';
import { startPortalListeners } from '../../src/modules/portal/listeners.ts';
import type { PortalDeps } from '../../src/modules/portal/deps.ts';
import { erasePortalData } from '../../src/modules/portal/erase.ts';
import { PortalLinkService } from '../../src/modules/portal/links.ts';
import { PortalPrefs } from '../../src/modules/portal/prefs.ts';
import { admission } from '../../src/modules/portal/auth/portalAuth.ts';
import { PushService } from '../../src/modules/portal/push/push.ts';
import { FakePushSender, FAKE_VAPID_PUBLIC_KEY } from '../fakes/fakePushSender.ts';
import { SilenceService } from '../../src/modules/portal/silence.ts';
import type { SuggestionsDeps } from '../../src/modules/suggestions/deps.ts';
import { SuggestionRepo } from '../../src/modules/suggestions/suggestionRepo.ts';
import { SuggestionService } from '../../src/modules/suggestions/suggestionService.ts';
import { CloseService } from '../../src/modules/tickets/closeService.ts';
import type { TicketsDeps } from '../../src/modules/tickets/deps.ts';
import { TicketParticipants } from '../../src/modules/tickets/participants.ts';
import { TicketRepo } from '../../src/modules/tickets/ticketRepo.ts';
import { TicketService } from '../../src/modules/tickets/ticketService.ts';
import { RsvpService } from '../../src/modules/events/rsvpService.ts';
import { AccountService } from '../../src/modules/members/accountService.ts';
import { RegistrationService } from '../../src/modules/members/registrationService.ts';
import { LoginLinks } from '../../src/core/web/loginLinks.ts';
import { REDEEM_JOB, RedeemWorker } from '../../src/modules/giftcodes/redeemWorker.ts';
import { ERASE_JOB, deleteOnDiscordJob, eraseBridgeData } from '../../src/modules/bridge/erase.ts';
import { TranslateService } from '../../src/modules/translate/translateService.ts';
import { TranslateRepo } from '../../src/modules/translate/translateRepo.ts';
import { loadTranslateConfig } from '../../src/modules/translate/translateConfig.ts';
import { WritingDrafts } from '../../src/modules/writing/drafts.ts';
import { WritingService } from '../../src/modules/writing/writingService.ts';
import { FakeTranslator } from '../fakes/fakeTranslator.ts';
import { FakeWriter } from '../fakes/fakeWriter.ts';
import { WRITING_TEST_DEFAULTS } from '../int/helpers/aiEnv.ts';
import { truncateAll } from '../int/helpers/db.ts';
import { adminEnv, PERSONAS } from '../int/helpers/adminEnv.ts';
import { assertLocalDatabase } from '../helpers/localDatabase.ts';
import { lookedUp } from '../fakes/accountData.ts';
import { E2eLookup } from './lookup.ts';
import { E2eRedeemer } from './redeemer.ts';
import { resetE2e, SEED_PORTAL_PEOPLE, seedE2e } from './seed.ts';
import { TestLogin } from './testLogin.ts';
import { TestPortalLogin } from './testPortalLogin.ts';

/**
 * The server of the end-to-end tests: a test database emptied and seeded, the fake gateway,
 * the real admin app with the fake sign-in and the files of web/dist on 127.0.0.1:8181, and the portal of the members
 * on the same parts on 127.0.0.1:8182. Run from the repository root.
 */
const PORT = 8181;
const PORTAL_PORT = 8182;
// The same panel behind a proxy that serves it under a path.
const UNDER_PATH_PORT = 8183;
export const E2E_ORIGIN = `http://localhost:${PORT}`;
export const E2E_PORTAL_ORIGIN = `http://localhost:${PORTAL_PORT}`;
const PLATFORM_PORT = 8184;
export const E2E_PLATFORM = `http://localhost:${PLATFORM_PORT}/s/platform`;
export const E2E_UNDER_PATH = `http://localhost:${UNDER_PATH_PORT}/s/panel`;
const url =
  process.env.E2E_DATABASE_URL ??
  process.env.TEST_DATABASE_URL ??
  'postgres://frostpact:frostpact@127.0.0.1:54329/frostpact_test';

// It empties the tables: never against production or a database that is not on this machine.
assertLocalDatabase(url, 'the e2e server');

const handle = createDb(url);
await runMigrations(handle.db);
await truncateAll(handle.db);
const env = await adminEnv(
  handle.db,
  {
    logger: pino({ level: process.env.E2E_LOG ?? 'warn' }),
    publicUrl: E2E_ORIGIN,
    brandDir: null,
    webRoot: 'web/dist',
    now: () => new Date(),
    modules: {
      events: true,
      giftcodes: true,
      giftcodeRedeem: true,
      donations: true,
      portal: true,
      chat: true,
      ai: true,
    },
  },
  { provider: new E2eLookup(), redeemer: new E2eRedeemer(), pollMs: 500, portalUrl: E2E_PORTAL_ORIGIN },
);
// The writing help with the FakeWriter, on the defaults of the bot, as the writing module registers them.
env.ai.settings.register('writing', WRITING_TEST_DEFAULTS);
// The gift code queue runs as in the bot: a code added from the panel is checked, then redeemed for every account,
// one request at a time, the pause between two requests real.
const worker = new RedeemWorker({
  ...env.giftDeps,
  delayMs: 1_000,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});
env.scheduler.register(REDEEM_JOB, () => worker.run());
// The chat of the portal as the bridge module registers it (listenForChat is not needed: the fake server has no
// client, the test routes hand the messages of Discord to the inbox).
const bridge = env.bridge;
if (!bridge) throw new Error('the e2e server needs the chat of the portal');
// adminEnv gives every service one shared clock object fixed on a day of 2026-11-24 (`clock.now`); the stories need
// real time (message dates, silences, ids of the fake Discord). Redefining `now` here changes it for EVERY service
// built on that object (members, events, sessions of the panel), not only for the bridge.
Object.defineProperty(env.clock, 'now', { get: () => new Date() });
env.scheduler.registerRecurring('bridge.purge_uploads', 10 * 60_000, async () => {
  await bridge.uploads.purge();
  await bridge.uploads.sweep();
});
env.scheduler.registerRecurring('bridge.trim_media', 60 * 60_000, async () => {
  await bridge.media.trim();
  await bridge.media.sweep();
});
env.scheduler.register(ERASE_JOB, deleteOnDiscordJob(bridge));
env.membersDeps.userData.onErase('bridge', (id) => eraseBridgeData(bridge, id));
env.scheduler.start();
// The services of the tickets and of the suggestions as the portal builds them: the notices reach its handler.
const ticketDeps: TicketsDeps = {
  repo: new TicketRepo(handle.db),
  participants: new TicketParticipants(handle.db),
  members: env.members,
  provider: env.provider,
  alliances: env.repo,
  setup: env.setup,
  gateway: () => env.gw,
  audit: env.audit,
  identities: env.identities,
  scheduler: env.scheduler,
  logger: env.logger,
  adminRoleId: 'admin',
  notices: env.notices,
};
const ticketService = new TicketService(ticketDeps);
const suggestionDeps: SuggestionsDeps = {
  repo: new SuggestionRepo(handle.db),
  alliances: env.repo,
  setup: env.setup,
  gateway: () => env.gw,
  audit: env.audit,
  identities: env.identities,
  logger: env.logger,
  notices: env.notices,
};
const suggestionService = new SuggestionService(suggestionDeps);
await seedE2e({ ...env, db: handle.db, suggestions: suggestionService }, new Date());
// Dozens of sign-ins a minute from one IP: the limit has its own integration test. The members of the
// fake server are read at every request: the reset between two stories gives them back their names and roles.
const { app, closeStreams } = createAdminApp({
  ...env.deps,
  loginMethods: [
    new TestLogin(() => resetE2e({ ...env, db: handle.db, suggestions: suggestionService }, new Date())),
  ],
  signInsPerMinute: 1000,
  directoryRefreshMs: 0,
});
const { app: underPathApp, closeStreams: closeUnderPathStreams } = createAdminApp({
  ...env.deps,
  publicUrl: E2E_UNDER_PATH,
  loginMethods: [
    new TestLogin(() => resetE2e({ ...env, db: handle.db, suggestions: suggestionService }, new Date())),
  ],
  signInsPerMinute: 1000,
  directoryRefreshMs: 0,
});
// The same panel with the identities of a hosting platform: no sign-in, no cookie. Only when the public key is given.
const platformPublicKey = process.env.E2E_PLATFORM_PUBLIC_KEY;
const platformPanel = platformPublicKey
  ? createAdminApp({
      ...env.deps,
      publicUrl: E2E_PLATFORM,
      loginMethods: [],
      platform: { publicKeys: [platformKey(platformPublicKey)], url: 'http://localhost:8199' },
      directoryRefreshMs: 0,
    })
  : null;

// The portal: the same services, open, a personal link and the fake Discord sign-in. The limits per IP are raised as
// the sign-in's: every story signs in and registers again.
const pushSender = new FakePushSender();
const reset = async () => {
  pushSender.clear();
  await resetE2e({ ...env, db: handle.db, suggestions: suggestionService }, new Date());
};
const links = new LoginLinks(handle.db);
const linkService = new PortalLinkService({
  links,
  audit: env.audit,
  publicUrl: E2E_PORTAL_ORIGIN,
  open: true,
});
const portalAdmitted = admission(true, {
  identities: env.identities,
  gateway: () => env.gw,
  actors: env.actors,
});
const portalDeps: PortalDeps = {
  db: handle.db,
  logger: env.logger,
  gateway: () => env.gw,
  actors: env.actors,
  identities: env.identities,
  members: env.members,
  registration: new RegistrationService(env.membersDeps),
  accounts: new AccountService(env.membersDeps),
  alliances: env.repo,
  prefs: new PortalPrefs(handle.db),
  allianceRoles: async () => allianceRolesOf(await env.managed.list()),
  sessions: env.sessions,
  audit: env.audit,
  silences: new SilenceService({
    db: handle.db,
    audit: env.audit,
    identities: env.identities,
    members: env.members,
    notices: env.notices,
    logger: env.logger,
  }),
  links,
  linkService,
  publicUrl: E2E_PORTAL_ORIGIN,
  brand: 'Frostpact',
  adminUrl: E2E_ORIGIN,
  open: true,
  admitted: portalAdmitted,
  notices: env.notices,
  push: new PushService({
    db: handle.db,
    sender: pushSender,
    publicKey: FAKE_VAPID_PUBLIC_KEY,
    admitted: portalAdmitted,
    logger: env.logger,
    now: () => new Date(),
  }),
  modules: { giftcodes: true },
  events: { rsvp: new RsvpService(env.eventsDeps, env.occurrences) },
  tickets: {
    service: ticketService,
    close: new CloseService(ticketDeps, ticketService),
    participants: ticketDeps.participants,
    repo: ticketDeps.repo,
  },
  suggestions: {
    service: suggestionService,
    repo: suggestionDeps.repo,
    forumId: () => env.setup.channelId('suggestions', null),
  },
  chat: env.bridge,
  translate: new TranslateService({
    repo: new TranslateRepo(handle.db),
    translator: new FakeTranslator(),
    gateway: () => env.gw,
    audit: env.audit,
    scheduler: env.scheduler,
    logger: env.logger,
    flags: loadTranslateConfig('config').flags,
    settings: () => env.ai.settings.get('translate'),
    ledger: env.ai.ledger,
    publicTtlMin: 10,
    clock: () => new Date(),
  }),
  writing: new WritingService({
    writer: new FakeWriter(),
    drafts: new WritingDrafts(handle.db),
    ledger: env.ai.ledger,
    audit: env.audit,
    logger: env.logger,
    settings: () => env.ai.settings.get('writing'),
    clock: () => new Date(),
  }),
  live: env.live,
  guildId: 'guild-1',
  picksKey: Buffer.alloc(32, 7),
  peoplePerMinute: 1000,
  backfillDays: env.giftDeps.backfillDays,
  maxFarmAccounts: env.membersDeps.maxFarmAccounts,
  platform: null,
  loginMethods: [
    new TestPortalLogin(
      reset,
      {
        identityOf: (nickname) => SEED_PORTAL_PEOPLE.get(nickname) ?? null,
        linkService,
        actor: async () => env.identities.forDiscord(PERSONAS.vik.id),
        setRank: (identityId, rank) => env.members.setRank(identityId, rank),
        approveStaff: async (discordId) => {
          const identity = await env.identities.forDiscord(discordId);
          const by = await env.identities.forDiscord(PERSONAS.vik.id);
          await env.members.submitRequest(
            identity,
            env.elm.id,
            lookedUp('411111160', { nickname: 'VikChief' }),
            new Date(),
          );
          await env.members.approve(identity, 'R5', by, new Date());
        },
      },
      {
        gw: env.gw,
        bridge,
        channelOf: (name) => {
          for (const c of env.gw.channels.values()) if (c.name === name) return c.id;
          // Two posts with one title: the newest, the one the story has just made (ids grow with time).
          let post: string | null = null;
          for (const p of env.gw.posts.values())
            if (p.name === name && (post === null || BigInt(p.id) > BigInt(post))) post = p.id;
          return post;
        },
      },
      {
        pushes: () => pushSender.sent.map(({ endpoint, payload }) => ({ endpoint, payload })),
        announcement: async (eventName) => {
          const event = (await env.eventRepo.listEvents('all')).find((e) => e.name === eventName);
          if (!event) return null;
          const open = (await env.eventRepo.occurrences(event.id)).find(
            (o) => o.status === 'posted' && o.messageId !== null,
          );
          const embed = open?.messageId
            ? env.gw.messages.get(open.messageId)?.payload.embeds?.[0]
            : undefined;
          if (!embed) return null;
          const data = 'toJSON' in embed ? embed.toJSON() : embed;
          const fields = (data as { fields?: { name: string; value: string }[] }).fields ?? [];
          return fields.map(({ name, value }) => ({ name, value }));
        },
      },
    ),
  ],
  brandDir: null,
  webRoot: 'web/dist',
  ready: () => true,
  now: () => new Date(),
  signInsPerMinute: 1000,
  linksPerMinute: 1000,
  registrationsPerHour: 1000,
  calendarPerMinute: 1000,
};
// What the module registers: Delete my data also erases the data of the portal.
env.membersDeps.userData.onErase('portal', (id) => erasePortalData(portalDeps, id));
// What the tickets module registers: the person leaves every ticket.
env.membersDeps.userData.onErase('tickets', (id) => ticketDeps.participants.eraseOf(id));
const {
  app: portalApp,
  closeStreams: closePortalStreams,
  services: portalServices,
} = createPortalApp(portalDeps);
startPortalListeners(portalDeps, portalServices);

const listeners = new WebListeners(env.logger);
listeners.add('e2e', PORT, app, closeStreams);
listeners.add('e2e-under-path', UNDER_PATH_PORT, underPathApp, closeUnderPathStreams);
if (platformPanel)
  listeners.add('e2e-platform', PLATFORM_PORT, platformPanel.app, platformPanel.closeStreams);
listeners.add('e2e-portal', PORTAL_PORT, portalApp, closePortalStreams);
await listeners.start('127.0.0.1');
console.log(`e2e server on ${E2E_ORIGIN}`);

const stop = async () => {
  await env.scheduler.stop(5_000);
  await listeners.stop();
  await handle.close();
  process.exit(0);
};
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());
