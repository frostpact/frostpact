import { allianceRolesOf } from '../../../src/core/actor.ts';
import type { PlayerDataProvider } from '../../../src/adapters/playerData.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import { PORTAL_SESSION_COOKIE } from '../../../src/core/web/cookies.ts';
import { LoginLinks } from '../../../src/core/web/loginLinks.ts';
import { RsvpService } from '../../../src/modules/events/rsvpService.ts';
import { AccountService } from '../../../src/modules/members/accountService.ts';
import { RegistrationService } from '../../../src/modules/members/registrationService.ts';
import { createPortalApp } from '../../../src/modules/portal/app.ts';
import { startPortalListeners } from '../../../src/modules/portal/listeners.ts';
import type { PortalDeps } from '../../../src/modules/portal/deps.ts';
import { erasePortalData } from '../../../src/modules/portal/erase.ts';
import { ERASE_JOB, deleteOnDiscordJob, eraseBridgeData } from '../../../src/modules/bridge/erase.ts';
import { PortalLinkService } from '../../../src/modules/portal/links.ts';
import { PortalPrefs } from '../../../src/modules/portal/prefs.ts';
import { PushService } from '../../../src/modules/portal/push/push.ts';
import { admission } from '../../../src/modules/portal/auth/portalAuth.ts';
import { hashToken } from '../../../src/core/web/sessions.ts';
import type { PortalLanguage } from '../../../src/modules/portal/api/types.ts';
import { SilenceService } from '../../../src/modules/portal/silence.ts';
import type { SuggestionsDeps } from '../../../src/modules/suggestions/deps.ts';
import { SuggestionRepo } from '../../../src/modules/suggestions/suggestionRepo.ts';
import { SuggestionService } from '../../../src/modules/suggestions/suggestionService.ts';
import { CloseService } from '../../../src/modules/tickets/closeService.ts';
import type { TicketsDeps } from '../../../src/modules/tickets/deps.ts';
import { TicketParticipants } from '../../../src/modules/tickets/participants.ts';
import { TicketRepo } from '../../../src/modules/tickets/ticketRepo.ts';
import { TicketService } from '../../../src/modules/tickets/ticketService.ts';
import { FakePushSender, FAKE_VAPID_PUBLIC_KEY } from '../../fakes/fakePushSender.ts';
import { browserKeys } from '../../fixtures/webPush.ts';
import { FakePlayerData } from '../../fakes/fakePlayerData.ts';
import { TestPortalLogin } from '../../e2e/testPortalLogin.ts';
import { adminEnv, ORIGIN, type AdminEnvOptions } from './adminEnv.ts';

/** The options of adminEnv and the pushes, off unless a test turns them on. */
export type PortalEnvOptions<P extends PlayerDataProvider> = AdminEnvOptions<P> & { pushes?: boolean };

export const PORTAL_ORIGIN = 'https://portal.test';

/**
 * adminEnv (the alliances ELM and OAK, the fake server, the personas root, vik, dax and mira) and the portal app on
 * the same parts, requests through app.request().
 */
export async function portalEnv<P extends PlayerDataProvider = FakePlayerData>(
  db: Parameters<typeof adminEnv>[0],
  over: Partial<PortalDeps> = {},
  opts: PortalEnvOptions<P> = {},
) {
  const e = await adminEnv(db, {}, opts);
  const links = new LoginLinks(db);
  const open = over.open ?? true;
  const admitted =
    over.admitted ?? admission(open, { identities: e.identities, gateway: () => e.gw, actors: e.actors });
  // Always built, so the tests can read it; the service only gets it with `pushes: true`.
  const pushSender = new FakePushSender();
  // The services of the tickets and of the suggestions as the portal builds them: the notices reach its handler.
  const ticketDeps: TicketsDeps = {
    repo: new TicketRepo(db),
    participants: new TicketParticipants(db),
    members: e.members,
    provider: e.provider,
    alliances: e.repo,
    setup: e.setup,
    gateway: () => e.gw,
    audit: e.audit,
    identities: e.identities,
    scheduler: e.scheduler,
    logger: e.logger,
    adminRoleId: 'admin',
    notices: e.notices,
  };
  const ticketService = new TicketService(ticketDeps);
  const suggestionDeps: SuggestionsDeps = {
    repo: new SuggestionRepo(db),
    alliances: e.repo,
    setup: e.setup,
    gateway: () => e.gw,
    audit: e.audit,
    identities: e.identities,
    logger: e.logger,
    notices: e.notices,
  };
  const deps: PortalDeps = {
    db,
    logger: e.logger,
    gateway: () => e.gw,
    actors: e.actors,
    identities: e.identities,
    members: e.members,
    registration: new RegistrationService(e.membersDeps),
    accounts: new AccountService(e.membersDeps),
    alliances: e.repo,
    prefs: new PortalPrefs(db),
    allianceRoles: async () => allianceRolesOf(await e.managed.list()),
    sessions: e.sessions,
    audit: e.audit,
    silences: new SilenceService({
      db,
      audit: e.audit,
      identities: e.identities,
      members: e.members,
      notices: e.notices,
      logger: e.logger,
    }),
    links,
    linkService: new PortalLinkService({ links, audit: e.audit, publicUrl: PORTAL_ORIGIN, open }),
    publicUrl: PORTAL_ORIGIN,
    brand: opts.brand ?? 'Frostpact',
    adminUrl: ORIGIN,
    open,
    admitted,
    notices: e.notices,
    push: new PushService({
      db,
      sender: opts.pushes ? pushSender : null,
      publicKey: opts.pushes ? FAKE_VAPID_PUBLIC_KEY : null,
      admitted,
      logger: e.logger,
      now: () => e.clock.now,
    }),
    modules: { giftcodes: true },
    events: { rsvp: new RsvpService(e.eventsDeps, e.occurrences) },
    tickets: {
      service: ticketService,
      close: new CloseService(ticketDeps, ticketService),
      participants: ticketDeps.participants,
      repo: ticketDeps.repo,
    },
    suggestions: {
      service: new SuggestionService(suggestionDeps),
      repo: suggestionDeps.repo,
      forumId: () => e.setup.channelId('suggestions', null),
    },
    chat: e.bridge,
    translate: null,
    writing: over.writing ?? null,
    live: e.live,
    guildId: 'guild-1',
    picksKey: Buffer.alloc(32, 7),
    backfillDays: 14,
    maxFarmAccounts: e.membersDeps.maxFarmAccounts,
    platform: null,
    loginMethods: [new TestPortalLogin()],
    brandDir: null,
    webRoot: null,
    ready: () => true,
    now: () => e.clock.now,
    ...over,
  };
  // What the module registers: /unregister and Delete my data also erase the data of the portal.
  e.membersDeps.userData.onErase('portal', (id) => erasePortalData(deps, id));
  // What the tickets module registers: the person leaves every ticket.
  e.membersDeps.userData.onErase('tickets', (id) => ticketDeps.participants.eraseOf(id));
  // The chat, when there is one: its eraser and the job that deletes on Discord, as the bridge module registers them.
  if (e.bridge) {
    const bridge = e.bridge;
    bridge.deps.scheduler.register(ERASE_JOB, deleteOnDiscordJob(bridge));
    e.membersDeps.userData.onErase('bridge', (id) => eraseBridgeData(bridge, id));
  }
  const { app: portal, closeStreams, services } = createPortalApp(deps);
  // What the module starts after the app; a test can stop them and start them again.
  const stopListeners = startPortalListeners(deps, services);
  /** A GET of the portal. */
  const portalGet = async (
    path: string,
    cookie: string | null = null,
    headers: Record<string, string> = {},
  ) => portal.request(path, { headers: { ...(cookie === null ? {} : { cookie }), ...headers } });
  /** A change with the headers of the portal. */
  const portalSend = async (
    method: string,
    path: string,
    body: unknown = {},
    cookie: string | null = null,
    headers: Record<string, string> = {},
  ) =>
    portal.request(path, {
      method,
      body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json',
        'X-Portal': '1',
        Origin: PORTAL_ORIGIN,
        ...(cookie === null ? {} : { cookie }),
        ...headers,
      },
    });
  /** A session of the person straight in web_sessions; returns the Cookie header. */
  const portalCookie = async (identityId: IdentityId, at: Date = e.clock.now): Promise<string> =>
    `${PORTAL_SESSION_COOKIE}=${await e.sessions.create('portal', { kind: 'portal_member', id: identityId }, at)}`;
  /** A new session of the person with a subscription of a browser (only with `pushes: true`). */
  const subscribeFor = async (identityId: IdentityId, name: string, language: PortalLanguage = 'en') => {
    const token = await e.sessions.create('portal', { kind: 'portal_member', id: identityId }, e.clock.now);
    const endpoint = `https://fcm.googleapis.com/fcm/send/${name}`;
    const keys = browserKeys();
    await deps.push.subscribe({
      identityId,
      sessionHash: hashToken(token),
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.authText,
      language,
    });
    return { token, endpoint, p256dh: keys.p256dh, auth: keys.authText };
  };
  /** Waits for the pushes still going out in the background. */
  const settle = () => deps.push.idle();
  return {
    ...e,
    portal,
    closeStreams,
    services,
    stopListeners,
    portalDeps: deps,
    portalGet,
    portalSend,
    portalCookie,
    pushSender,
    subscribeFor,
    settle,
  };
}
