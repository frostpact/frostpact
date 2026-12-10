import { Hono } from 'hono';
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
import { basePathOf, locationUnder, pathUnder } from '../../core/web/basePath.ts';
import { spaStatic } from '../../core/web/static.ts';
import { giftcodesStrings } from '../giftcodes/strings.ts';
import { requireStaff, type AdminEnv } from './auth/session.ts';
import { StaffAuth } from './auth/staff.ts';
import type { AdminDeps } from './deps.ts';
import { MemberDirectory } from './directory.ts';
import { groupsFor } from './live.ts';
import { textNames } from './read/people.ts';
import { mountActivityRoutes } from './routes/activity.ts';
import { mountAddRoutes } from './routes/add.ts';
import { mountAlliancesRoutes } from './routes/alliances.ts';
import { mountAttendanceRoutes } from './routes/attendance.ts';
import { mountAuthRoutes } from './routes/auth.ts';
import { mountDiplomatsRoutes } from './routes/diplomats.ts';
import { mountDonationsRoutes } from './routes/donations.ts';
import { mountEventsRoutes } from './routes/events.ts';
import { mountExportsRoutes } from './routes/exports.ts';
import { mountGiftCodesRoutes } from './routes/giftcodes.ts';
import { mountMembersRoutes } from './routes/members.ts';
import { mountPortalRoutes } from './routes/portal.ts';
import { mountPortalChannelsRoutes } from './routes/portalChannels.ts';
import { mountOverviewRoutes } from './routes/overview.ts';
import { mountRequestsRoutes } from './routes/requests.ts';
import { mountAiRoutes } from './routes/ai.ts';
import { mountSettingsRoutes } from './routes/settings.ts';
import type { AdminServices } from './routes/services.ts';
import { mountStaffRoutes } from './routes/staff.ts';
import { webRewrite } from './strings.ts';

/**
 * The single marks of attendance a minute per session, a bucket of their own: a big
 * alliance marked one by one is hundreds of clicks, each repeatable and without effects on Discord.
 */
export const MARKS_PER_MINUTE = 300;
const SINGLE_MARK = /^\/api\/admin\/occurrences\/[^/]+\/attendance\/[^/]+$/;

/** The mark route (PUT a mark): it counts against the marks bucket, not the changes one. */
export function isSingleMark(method: string, path: string): boolean {
  return method === 'PUT' && SINGLE_MARK.test(path);
}

export interface AdminApp {
  app: Hono<AdminEnv>;
  /** Ends the open streams: the listener calls it before closing. */
  closeStreams: () => Promise<void>;
}

/**
 * The staff panel: sign-in, the API under /api/admin and the files of web/. The module,
 * the integration tests and the end-to-end server all build it here.
 */
export function createAdminApp(deps: AdminDeps): AdminApp {
  const staff = new StaffAuth({
    gateway: deps.gateway,
    actors: deps.actors,
    identities: deps.identities,
    portal: deps.portal?.auth ?? null,
  });
  const s: AdminServices = {
    deps,
    staff,
    session: { sessions: deps.sessions, staff, logger: deps.logger, now: deps.now },
    directory: new MemberDirectory({
      gateway: deps.gateway,
      diplomatRoleId: () => deps.setup.roleId('diplomat', null),
      logger: deps.logger,
      now: () => deps.now().getTime(),
      ...(deps.directoryRefreshMs !== undefined && { refreshMs: deps.directoryRefreshMs }),
    }),
    hub: new SseHub({ live: deps.live, logger: deps.logger, groupsOf: groupsFor, ...deps.sse }),
  };
  const changes = new RateLimiter(CHANGES_PER_MINUTE, 60_000);
  const marks = new RateLimiter(deps.marksPerMinute ?? MARKS_PER_MINUTE, 60_000);

  // The panel may live under a path of its public address (https://example.org/panel): the routes see the paths
  // without it, and the redirects get it back.
  const base = basePathOf(deps.publicUrl);
  const origin = new URL(deps.publicUrl).origin;
  const app = new Hono<AdminEnv>({ getPath: pathUnder(base) });
  app.use(locationUnder(base));
  app.onError(
    apiErrorHandler(deps.logger, {
      permissionMessages: [coreStrings.noPermission, giftcodesStrings.staffOnly],
      // The texts that point to Discord say what to do in the panel; the names of the last
      // directory read: an error answer never waits for Discord.
      plain: (text) => plainText(webRewrite(text), textNames(s.directory.peek())),
    }),
  );
  app.use(requestLog(deps.logger));
  app.use(securityHeaders());
  app.use(compress());
  app.use('/api/*', noStore());
  app.use('/auth/*', noStore());
  app.notFound((c) =>
    c.req.path.startsWith('/api/')
      ? c.json({ error: { code: 'not_found', message: webStrings.notFound } }, 404)
      : c.text('Not found', 404),
  );

  mountAuthRoutes(app, s);

  // The API: CSRF and body rules on every change, then the staff of the session.
  app.use('/api/*', csrfGuard(origin), ...jsonBodyOnly());
  app.use('/api/admin/*', async (_c, next) => {
    if (!deps.ready()) throw new ApiError(503, 'starting', webStrings.starting);
    // Every audit row written inside a panel request gets via: panel.
    await auditOrigin.run('panel', next);
  });
  app.use('/api/admin/*', requireStaff(s.session, deps.platform, deps.publicUrl));
  app.use(
    '/api/admin/*',
    rateLimit(changes, (c) =>
      isMutation(c.req.method) && !isSingleMark(c.req.method, c.req.path) ? c.var.staff.token : null,
    ),
  );
  app.use(
    '/api/admin/*',
    rateLimit(marks, (c) => (isSingleMark(c.req.method, c.req.path) ? c.var.staff.token : null)),
  );

  mountStaffRoutes(app, s);
  mountOverviewRoutes(app, s);
  mountMembersRoutes(app, s);
  mountPortalRoutes(app, s);
  mountPortalChannelsRoutes(app, s);
  mountDiplomatsRoutes(app, s);
  mountAddRoutes(app, s);
  mountRequestsRoutes(app, s);
  mountEventsRoutes(app, s);
  mountAttendanceRoutes(app, s);
  mountActivityRoutes(app, s);
  mountGiftCodesRoutes(app, s);
  mountDonationsRoutes(app, s);
  mountAlliancesRoutes(app, s);
  mountSettingsRoutes(app, s);
  mountAiRoutes(app, s);
  mountExportsRoutes(app, s);

  // The web build: / goes to the staff area, every /admin/* path gets admin.html.
  app.get('/', (c) => c.redirect('/admin/', 302));
  // The icons of the installation from config/brand, before the ones of the build.
  app.use(brandIcons({ dir: deps.brandDir, logger: deps.logger }));
  if (deps.webRoot !== null)
    app.use(
      spaStatic({
        root: deps.webRoot,
        prefix: '/admin',
        entry: 'admin.html',
        page: {
          brand: deps.brand,
          title: `${deps.brand} Admin`,
          base: `${base}/`,
          ...(deps.platform !== null && {
            signIn: `${deps.platform.url}/auth/sign-in?to=${encodeURIComponent(deps.publicUrl)}`,
            signOut: `${deps.platform.url}/auth/sign-out`,
          }),
        },
      }),
    );

  return { app, closeStreams: () => s.hub.closeAll() };
}
