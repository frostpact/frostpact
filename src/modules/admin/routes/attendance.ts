import { zValidator } from '@hono/zod-validator';
import type { Hono, MiddlewareHandler } from 'hono';
import type { Actor } from '../../../core/permissions.ts';
import type { AttendanceMatrix } from '../api/types.ts';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import type { OccurrenceRow } from '../../events/types.ts';
import { attendanceQuery, emptyBody, markBody, markParam, occurrenceParam } from '../api/schemas.ts';
import type { MarkResult } from '../api/types.ts';
import type { AdminEnv } from '../auth/session.ts';
import type { AdminEvents } from '../deps.ts';
import { EMPTY_SNAPSHOT } from '../directory.ts';
import { AttendanceReader } from '../read/attendance.ts';
import { EventsReader, type EventRecord } from '../read/events.ts';
import { checkEventScope, viewScope, type ViewScope } from '../scope.ts';
import { adminStrings } from '../strings.ts';
import { manageEvents } from '../verdicts.ts';
import type { AdminServices } from './services.ts';

/** The query of the matrix, with the defaults of api/schemas.ts already applied (the matrix, and its export). */
export interface MatrixQuery {
  alliance?: string | undefined;
  event?: string | undefined;
  period: '4w' | '8w';
}

/**
 * The matrix of the matrix for a staff member: `?alliance=` of another alliance 403, an unknown event 404, an alliance event
 * of another alliance 403. The scope comes back with it, for the name of an export.
 */
export async function readMatrix(
  s: AdminServices,
  actor: Actor,
  query: MatrixQuery,
): Promise<{ matrix: AttendanceMatrix; scope: ViewScope }> {
  const { deps } = s;
  const alliances = await deps.alliances.list();
  const scope = viewScope(
    actor,
    alliances,
    query.alliance === undefined ? undefined : Number(query.alliance),
  );
  let only: EventRecord | null = null;
  if (query.event !== undefined) {
    const found = await new EventsReader({
      db: deps.db,
      identities: deps.identities,
      gateway: deps.gateway,
    }).get(Number(query.event));
    if (!found) throw new ApiError(404, 'not_found', adminStrings.eventNotFound);
    checkEventScope(actor, alliances, found.event.allianceId);
    only = found;
  }
  const reader = new AttendanceReader({ db: deps.db, identities: deps.identities, gateway: deps.gateway });
  const matrix = await reader.matrix(
    actor,
    scope,
    only,
    query.period,
    await s.directory.snapshot(),
    deps.now(),
  );
  return { matrix, scope };
}

/**
 * One occurrence with its people, the staff's marks through AttendanceService,
 * and the attendance matrix of the alliances in scope.
 */
export function mountAttendanceRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  const reader = new AttendanceReader({ db: deps.db, identities: deps.identities, gateway: deps.gateway });
  /**
   * The answer of a mark already saved: a failed read of Discord (the server's members, the channel) leaves a name out
   * instead of answering 500, as for the actions on events.
   */
  const answerReader = new AttendanceReader({
    db: deps.db,
    identities: deps.identities,
    gateway: () => ({
      getChannel: (id: string) =>
        deps
          .gateway()
          .getChannel(id)
          .catch(() => null),
    }),
  });
  const directoryAfter = async () =>
    s.directory.peek() ?? (await s.directory.snapshot().catch(() => null)) ?? EMPTY_SNAPSHOT;
  const services = (): AdminEvents => {
    if (!deps.modules.events || deps.events === null) {
      throw new ApiError(404, 'not_found', adminStrings.moduleOff);
    }
    return deps.events;
  };
  const moduleOn: MiddlewareHandler<AdminEnv> = async (_c, next) => {
    services();
    await next();
  };
  for (const path of ['/api/admin/occurrences/*', '/api/admin/attendance']) app.use(path, moduleOn);

  /**
   * The occurrence of a page or a mark: unknown → 404, of an alliance event of another alliance → 403; a mark also
   * needs the managers of the event (state events: the Admins). The service checks the rest (ended, member).
   */
  const occurrenceFor = async (
    actor: Actor,
    occurrenceId: number,
    mode: 'read' | 'manage',
  ): Promise<{ rec: EventRecord; occurrence: OccurrenceRow }> => {
    const found = await reader.find(occurrenceId);
    if (!found) throw new ApiError(404, 'not_found', adminStrings.occurrenceNotFound);
    checkEventScope(actor, await deps.alliances.list(), found.rec.event.allianceId);
    if (mode === 'manage') {
      const verdict = manageEvents(actor, found.rec.event.allianceId);
      if (!verdict.ok) throw new ApiError(403, 'forbidden', verdict.reason);
    }
    return found;
  };

  app.get(
    '/api/admin/occurrences/:occurrenceId',
    zValidator('param', occurrenceParam, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const { rec, occurrence } = await occurrenceFor(
        actor,
        Number(c.req.valid('param').occurrenceId),
        'read',
      );
      return c.json(
        await reader.occurrence(actor, rec, occurrence, await s.directory.snapshot(), deps.now()),
      );
    },
  );

  app.put(
    '/api/admin/occurrences/:occurrenceId/attendance/:memberId',
    zValidator('param', markParam, invalidHook),
    zValidator('json', markBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const { occurrenceId, memberId } = c.req.valid('param');
      const { rec, occurrence } = await occurrenceFor(actor, Number(occurrenceId), 'manage');
      const now = deps.now();
      await services().attendance.mark(actor, occurrence.id, memberId, c.req.valid('json').present, now);
      const row = await answerReader.person(rec, occurrence, memberId, await directoryAfter(), now);
      if (!row) throw new ApiError(404, 'not_found', adminStrings.memberNotFound);
      const body: MarkResult = { row };
      return c.json(body);
    },
  );

  app.post(
    '/api/admin/occurrences/:occurrenceId/attendance/from-answers',
    zValidator('param', occurrenceParam, invalidHook),
    zValidator('json', emptyBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const { rec, occurrence } = await occurrenceFor(
        actor,
        Number(c.req.valid('param').occurrenceId),
        'manage',
      );
      const now = deps.now();
      await services().attendance.markFromAnswers(actor, occurrence.id, now);
      return c.json(await answerReader.occurrence(actor, rec, occurrence, await directoryAfter(), now));
    },
  );

  app.get('/api/admin/attendance', zValidator('query', attendanceQuery, invalidHook), async (c) => {
    const { matrix } = await readMatrix(s, c.var.staff.actor, c.req.valid('query'));
    return c.json(matrix);
  });
}
