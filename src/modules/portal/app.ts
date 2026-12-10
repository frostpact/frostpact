import { Hono } from 'hono';
import { except } from 'hono/combine';
import { compress } from 'hono/compress';
import { auditOrigin } from '../../core/audit.ts';
import { coreStrings } from '../../core/strings.ts';
import { ApiError, apiErrorHandler, plainText, requestLog, webStrings } from '../../core/web/errors.ts';
import {
  CHANGES_PER_MINUTE,
  csrfGuard,
  isMutation,
  jsonBodyOnly,
  noStore,
  rateLimit,
  RateLimiter,
  securityHeaders,
} from '../../core/web/security.ts';
import { SseHub } from '../../core/web/sse.ts';
import { brandIcons } from '../../core/web/brandIcons.ts';
import { spaStatic } from '../../core/web/static.ts';
import { IdentityLinkRequests } from '../../core/identity/linkRequests.ts';
import { CalendarService } from './calendar/calendar.ts';
import { MANIFEST_PATH, portalManifest } from './manifest.ts';
import { ForumReader } from './chat/forumReader.ts';
import { DraftWriter } from './chat/draftWriter.ts';
import { ChatNames } from './chat/names.ts';
import { PeoplePicks } from './people.ts';
import { ChatReader } from './chat/reader.ts';
import { ChatStream } from './chat/stream.ts';
import { PostWriter } from './chat/postWriter.ts';
import { ChatWriter } from './chat/writer.ts';
import { PortalAuth } from './auth/portalAuth.ts';
import { portalSession, requireUnlessPublic, type PortalEnv } from './auth/session.ts';
import type { LiveEvent } from '../../core/live.ts';
import type { PortalDeps } from './deps.ts';
import { DiscordLinkService } from './discordLink.ts';
import { PortalNotifications } from './notify/notifications.ts';
import { PortalRegistration } from './registration.ts';
import { PortalSuggestions } from './suggestions.ts';
import { PortalTickets } from './tickets.ts';
import { portalStrings } from './strings.ts';
import { mountPortalAuthRoutes } from './routes/auth.ts';
import { mountAccountRoutes } from './routes/accounts.ts';
import { mountCalendarFeed, mountCalendarRoutes } from './routes/calendar.ts';
import { mountChannelStateRoutes } from './routes/channelState.ts';
import { mountChatRoutes } from './routes/chat.ts';
import { FORUM_POSTS_PATH, mountForumRoutes } from './routes/forums.ts';
import { mountDeleteMeRoutes } from './routes/deleteMe.ts';
import { mountDeviceRoutes } from './routes/devices.ts';
import { mountEventRoutes } from './routes/events.ts';
import { mountGiftCodeRoutes } from './routes/giftcodes.ts';
import { mountLinkRoutes } from './routes/link.ts';
import { mountLinkRequestRoutes } from './routes/linkRequests.ts';
import { mountMediaRoutes } from './routes/media.ts';
import { mountMeRoutes } from './routes/me.ts';
import { mountNotificationRoutes } from './routes/notifications.ts';
import { mountPeopleRoutes } from './routes/people.ts';
import { mountPrefsRoutes } from './routes/prefs.ts';
import { mountProfileRoutes } from './routes/profile.ts';
import { mountPushRoutes } from './routes/push.ts';
import { mountRegisterRoutes } from './routes/register.ts';
import { ChannelWatch } from './push/watching.ts';
import { mountWatchingRoutes, WATCHING_PATH } from './routes/watching.ts';
import { mountStreamRoutes } from './routes/stream.ts';
import { mountDonationRoutes } from './routes/donations.ts';
import { mountStaffPanelRoutes } from './routes/staffPanel.ts';
import { mountSuggestionRoutes } from './routes/suggestions.ts';
import { mountTicketRoutes } from './routes/tickets.ts';
import { mountSilenceRoutes } from './routes/silence.ts';
import { mountTranslateRoutes } from './routes/translate.ts';
import { mountUploadRoutes, UPLOAD_PATH } from './routes/uploads.ts';
import { mountWritingRoutes, WRITING_DRAFTS_PATH } from './routes/writing.ts';
import type { ChatServices, PortalServices } from './routes/services.ts';

/** The audit actions that change the lists of the tickets; `suggestion.author_lookup` changes nothing, so it is not listed. */
const TICKET_ACTIONS = new Set([
  'ticket.open',
  'ticket.claim',
  'ticket.add_user',
  'ticket.close',
  'ticket.accept',
]);
const SUGGESTION_ACTIONS = new Set(['suggestion.create', 'suggestion.status']);

/** The query groups of the portal a change of the bot invalidates: the chat, the events, the tickets, the suggestions. */
export function portalGroups(event: LiveEvent): string[] {
  if (event.kind !== 'audit') return [];
  if (event.action.startsWith('portal.channel.')) return ['chat'];
  if (event.action.startsWith('event.')) return ['events'];
  if (TICKET_ACTIONS.has(event.action)) return ['tickets'];
  if (SUGGESTION_ACTIONS.has(event.action)) return ['suggestions'];
  return [];
}

/** The portal of the members: sign-in, the API under /api/portal and the files of web/. */
export function createPortalApp(deps: PortalDeps): {
  app: Hono<PortalEnv>;
  closeStreams: () => Promise<void>;
  services: PortalServices;
} {
  const auth = new PortalAuth({
    identities: deps.identities,
    members: deps.members,
    gateway: deps.gateway,
    actors: deps.actors,
    allianceRoles: deps.allianceRoles,
    open: deps.open,
  });
  const registration = new PortalRegistration({
    registration: deps.registration,
    identities: deps.identities,
    alliances: deps.alliances,
    members: deps.members,
    logger: deps.logger,
    open: deps.open,
  });
  const discordLink = new DiscordLinkService({
    requests: new IdentityLinkRequests(deps.db),
    identities: deps.identities,
    members: deps.members,
    accounts: deps.accounts,
    audit: deps.audit,
    gateway: deps.gateway,
    notices: deps.notices,
    logger: deps.logger,
  });
  let chat: ChatServices | null = null;
  if (deps.chat) {
    const names = new ChatNames({
      db: deps.db,
      gateway: deps.gateway,
      identities: deps.identities,
      now: deps.now,
    });
    const reader = new ChatReader({ bridge: deps.chat, names, now: deps.now });
    const writer = new ChatWriter({ deps, bridge: deps.chat, names });
    chat = {
      bridge: deps.chat,
      names,
      reader,
      forums: new ForumReader({ bridge: deps.chat, names, reader, now: deps.now }),
      stream: new ChatStream({ reader, bridge: deps.chat, logger: deps.logger }),
      writer,
      posts: new PostWriter({ deps, bridge: deps.chat, writer, writing: deps.writing }),
      drafts: deps.writing
        ? new DraftWriter({ deps, bridge: deps.chat, writer, writing: deps.writing })
        : null,
    };
  }
  const hub = new SseHub({ live: deps.live, logger: deps.logger, groupsOf: portalGroups, ...deps.sse });
  const watching = new ChannelWatch((key) => hub.hasStream(key));
  const picks = new PeoplePicks(deps.picksKey);
  const s: PortalServices = {
    deps,
    auth,
    registration,
    discordLink,
    notifications: new PortalNotifications({ db: deps.db, live: deps.live, now: deps.now }),
    chat,
    picks,
    tickets:
      deps.tickets !== null && chat !== null
        ? new PortalTickets({ deps, parts: deps.tickets, chat, picks })
        : null,
    suggestions:
      deps.suggestions === null ? null : new PortalSuggestions({ deps, parts: deps.suggestions, chat }),
    hub,
    watching,
    calendar: new CalendarService({
      db: deps.db,
      members: deps.members,
      prefs: deps.prefs,
      alliances: deps.alliances,
      admitted: deps.admitted,
      events: deps.events !== null,
      publicUrl: deps.publicUrl,
      brand: deps.brand,
    }),
    session: { sessions: deps.sessions, auth, now: deps.now },
  };
  const changes = new RateLimiter(CHANGES_PER_MINUTE, 60_000);

  const app = new Hono<PortalEnv>();
  app.onError(
    apiErrorHandler(deps.logger, {
      permissionMessages: [coreStrings.noPermission],
      // Every 403 of the portal says the same: the web shows its own text for the code anyway.
      forbiddenMessage: portalStrings.forbidden,
      // The portal has no directory of names: a person without Discord stays "@portal member" here.
      plain: (text) => plainText(text, { user: () => null, channel: () => null }),
    }),
  );
  app.use(requestLog(deps.logger));
  // blob: for the thumbnails of the images a person is about to send (the panel keeps `'self' data:`).
  app.use(securityHeaders({ workerSrc: ["'self'"], imgSrc: ['blob:'] }));
  app.use(compress());
  app.use('/api/*', noStore());
  app.use('/auth/*', noStore());
  app.notFound((c) =>
    c.req.path.startsWith('/api/')
      ? c.json({ error: { code: 'not_found', message: webStrings.notFound } }, 404)
      : c.text('Not found', 404),
  );

  mountPortalAuthRoutes(app, s);

  // The API: CSRF and body rules on every change, then the person of the session.
  app.use('/api/*', csrfGuard(deps.publicUrl, 'X-Portal'));
  // JSON of 16 KB everywhere but the upload of an image, which has its own limit and form, the notes of the writing
  // help (8,000 characters of up to 4 bytes each, and the JSON around them) and a new forum post (10,000 characters of
  // up to 4 bytes each, and the JSON around them).
  app.use('/api/*', except([UPLOAD_PATH, WRITING_DRAFTS_PATH, FORUM_POSTS_PATH], ...jsonBodyOnly(16 * 1024)));
  app.use(WRITING_DRAFTS_PATH, ...jsonBodyOnly(64 * 1024));
  app.use(FORUM_POSTS_PATH, ...jsonBodyOnly(64 * 1024));
  app.use('/api/portal/*', async (_c, next) => {
    if (!deps.ready()) throw new ApiError(503, 'starting', webStrings.starting);
    // Every audit row written inside a portal request gets via: portal.
    await auditOrigin.run('portal', next);
  });
  app.use('/api/portal/*', portalSession(s.session), requireUnlessPublic());
  app.use(
    '/api/portal/*',
    rateLimit(changes, (c) =>
      isMutation(c.req.method) && c.var.portal && c.req.path !== WATCHING_PATH ? c.var.portal.token : null,
    ),
  );

  mountMeRoutes(app, s);
  mountLinkRoutes(app, s);
  mountRegisterRoutes(app, s);
  mountLinkRequestRoutes(app, s);
  mountPrefsRoutes(app, s);
  mountDeviceRoutes(app, s);
  mountDeleteMeRoutes(app, s);
  mountProfileRoutes(app, s);
  mountAccountRoutes(app, s);
  mountGiftCodeRoutes(app, s);
  mountEventRoutes(app, s);
  mountCalendarRoutes(app, s);
  mountPushRoutes(app, s);
  mountNotificationRoutes(app, s);
  mountChatRoutes(app, s);
  mountForumRoutes(app, s);
  mountPeopleRoutes(app, s);
  mountTicketRoutes(app, s);
  mountSuggestionRoutes(app, s);
  mountDonationRoutes(app, s);
  mountStaffPanelRoutes(app, s);
  mountUploadRoutes(app, s);
  mountTranslateRoutes(app, s);
  mountWritingRoutes(app, s);
  mountSilenceRoutes(app, s);
  mountChannelStateRoutes(app, s);
  mountStreamRoutes(app, s);
  mountWatchingRoutes(app, s);

  // The files of Discord for the chat: the same session as the API, never cached by a shared cache.
  app.use('/media/*', async (_c, next) => {
    if (!deps.ready()) throw new ApiError(503, 'starting', webStrings.starting);
    await next();
  });
  app.use('/media/*', portalSession(s.session));
  mountMediaRoutes(app, s);
  // The calendar file: no session, a limit per IP; before the pages of the web build.
  mountCalendarFeed(app, s);
  // The manifest with the name of the installation, before the files of the build.
  app.get(MANIFEST_PATH, (c) =>
    c.body(JSON.stringify(portalManifest(deps.brand)), 200, {
      'Content-Type': 'application/manifest+json',
      'Cache-Control': 'no-cache, no-transform',
    }),
  );

  // The web build: / goes to the portal, every /portal/* path gets portal.html.
  app.get('/', (c) => c.redirect('/portal/', 302));
  // The icons of the installation from config/brand, before the ones of the build.
  app.use(brandIcons({ dir: deps.brandDir, logger: deps.logger }));
  if (deps.webRoot !== null)
    app.use(
      spaStatic({
        root: deps.webRoot,
        prefix: '/portal',
        entry: 'portal.html',
        page: {
          brand: deps.brand,
          title: `${deps.brand} Portal`,
          base: '/',
          // The sign-in starts here, which ties it to this browser with a nonce, then goes to the platform; Sign out
          // ends the session of the portal, then the one of the platform.
          ...(deps.platform !== null && {
            signIn: '/auth/platform/login',
            signOut: `${deps.platform.url}/auth/sign-out`,
          }),
        },
      }),
    );

  return { app, closeStreams: () => s.hub.closeAll(), services: s };
}
