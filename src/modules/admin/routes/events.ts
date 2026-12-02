import { zValidator } from '@hono/zod-validator';
import type { Hono, MiddlewareHandler } from 'hono';
import type { ActionResult } from '../../../core/web/apiTypes.ts';
import { UserFacingError } from '../../../core/errors.ts';
import type { Actor } from '../../../core/permissions.ts';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { presetFits } from '../../events/presets.ts';
import { eventTitle } from '../../events/render.ts';
import { eventsStrings } from '../../events/strings.ts';
import type { EventRow } from '../../events/types.ts';
import { unix } from '../../structure/duration.ts';
import {
  emptyBody,
  eventCreateBody,
  eventOccurrenceParam,
  eventParam,
  eventsQuery,
  eventUpdateBody,
  occurrencesQuery,
} from '../api/schemas.ts';
import type { EventPresetsList, EventSaveResult, EventsList, EventStatusResult } from '../api/types.ts';
import type { AdminEnv } from '../auth/session.ts';
import type { AdminEvents } from '../deps.ts';
import { EMPTY_SNAPSHOT } from '../directory.ts';
import { AlliancesReader } from '../read/alliances.ts';
import { botRecurrence, EventsReader, toApiOccurrence, type EventRecord } from '../read/events.ts';
import { checkEventScope, staffScope, viewScope } from '../scope.ts';
import { adminStrings } from '../strings.ts';
import { manageEvents } from '../verdicts.ts';
import { actionResult } from './result.ts';
import type { AdminServices } from './services.ts';

/**
 * The events of the alliances in scope and the state events (open to the whole staff),
 * one event and its occurrences, the catalog; the changes go through EventService, the service of /event.
 */
export function mountEventsRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  const reader = new EventsReader({ db: deps.db, identities: deps.identities, gateway: deps.gateway });
  const alliances = new AlliancesReader(deps.db);
  /** The events services; the routes are 404 while the events module is off. */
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
  for (const path of ['/api/admin/events', '/api/admin/events/*', '/api/admin/event-presets']) {
    app.use(path, moduleOn);
  }

  /**
   * The event of a page or an action: unknown → 404, an alliance event of another alliance → 403; a change also
   * needs canManageEvents (state events: the Admins), with the reason of the verdict. The service checks it again.
   */
  const eventFor = async (actor: Actor, id: number, mode: 'read' | 'manage'): Promise<EventRecord> => {
    const rec = await reader.get(id);
    if (!rec) throw new ApiError(404, 'not_found', adminStrings.eventNotFound);
    checkEventScope(actor, await deps.alliances.list(), rec.event.allianceId);
    if (mode === 'manage') {
      const verdict = manageEvents(actor, rec.event.allianceId);
      if (!verdict.ok) throw new ApiError(403, 'forbidden', verdict.reason);
    }
    return rec;
  };

  /**
   * The reads of Discord in the answer of an action that is already done: a failure (Discord down, a REST error) leaves
   * a name out instead of answering 500, which would make the web try again and, for Create, make the event twice.
   */
  const channels = {
    getChannel: (id: string) =>
      deps
        .gateway()
        .getChannel(id)
        .catch(() => null),
  };
  const answerReader = new EventsReader({
    db: deps.db,
    identities: deps.identities,
    gateway: () => channels,
  });
  /** The answer of an action on an event: the bot's confirmation with the names of the server and the channel. */
  const result = async (event: EventRow, message: string): Promise<ActionResult> => {
    const channel = (await channels.getChannel(event.channelId))?.name ?? null;
    return actionResult(s, message, [], (id) => (id === event.channelId ? channel : null));
  };
  const apiEvent = async (event: EventRow) => {
    const rec = await reader.get(event.id);
    if (!rec) throw new ApiError(404, 'not_found', adminStrings.eventNotFound);
    const dir = s.directory.peek() ?? (await s.directory.snapshot().catch(() => null)) ?? EMPTY_SNAPSHOT;
    return answerReader.apiEvent(rec, dir);
  };

  app.get('/api/admin/events', zValidator('query', eventsQuery, invalidHook), async (c) => {
    const { actor } = c.var.staff;
    const { alliance, status } = c.req.valid('query');
    const botAlliances = await deps.alliances.list();
    // No filter: the alliances in scope and the state events; `state`: the state events; an id: that alliance.
    const sel =
      alliance === 'state'
        ? { allianceIds: [], state: true }
        : alliance !== undefined
          ? { allianceIds: viewScope(actor, botAlliances, Number(alliance)).allianceIds, state: false }
          : { allianceIds: staffScope(actor, botAlliances).allianceIds, state: true };
    const body: EventsList = {
      events: await reader.list(
        actor,
        sel,
        status,
        await alliances.list(actor),
        await s.directory.snapshot(),
        deps.now(),
      ),
    };
    return c.json(body);
  });

  app.get('/api/admin/event-presets', (c) => {
    const body: EventPresetsList = { presets: reader.presets(c.var.staff.actor, services().presets) };
    return c.json(body);
  });

  app.get('/api/admin/events/:id', zValidator('param', eventParam, invalidHook), async (c) => {
    const { actor } = c.var.staff;
    const rec = await eventFor(actor, Number(c.req.valid('param').id), 'read');
    return c.json(
      await reader.detail(actor, rec, await alliances.list(actor), await s.directory.snapshot(), deps.now()),
    );
  });

  app.get(
    '/api/admin/events/:id/occurrences',
    zValidator('param', eventParam, invalidHook),
    zValidator('query', occurrencesQuery, invalidHook),
    async (c) => {
      const rec = await eventFor(c.var.staff.actor, Number(c.req.valid('param').id), 'read');
      const { before, limit } = c.req.valid('query');
      return c.json(
        await reader.occurrences(rec.event, before === undefined ? undefined : new Date(before), limit),
      );
    },
  );

  app.post('/api/admin/events', zValidator('json', eventCreateBody, invalidHook), async (c) => {
    const { actor } = c.var.staff;
    const body = c.req.valid('json');
    const ev = services();
    const allianceId = body.allianceId === null ? null : Number(body.allianceId);
    if (allianceId !== null && !(await deps.alliances.findById(allianceId))) {
      throw new ApiError(404, 'not_found', adminStrings.allianceNotFound);
    }
    const verdict = manageEvents(actor, allianceId);
    if (!verdict.ok) throw new ApiError(403, 'forbidden', verdict.reason);
    if (body.presetKey !== null) {
      const preset = ev.presets.find((p) => p.key === body.presetKey);
      if (!preset) throw new UserFacingError(adminStrings.unknownPreset);
      // The rule of the wizard: a state preset only for a state event, an alliance preset only for an alliance one.
      if (!presetFits(preset, allianceId)) throw new UserFacingError(adminStrings.presetScope(preset.scope));
    }
    const { event, first } = await ev.service.create(
      actor,
      {
        allianceId,
        presetKey: body.presetKey,
        name: body.name,
        emoji: body.emoji,
        recurrence: botRecurrence(body.recurrence),
        startsAt: new Date(body.startsAt),
        durationMinutes: body.durationMinutes,
        reminderOffsetsMin: body.reminderOffsets,
        postAheadHours: body.postAheadHours,
        mentionRole: body.mentionRole,
        rsvpOptions: body.rsvpOptions,
      },
      deps.now(),
    );
    const message = eventsStrings.eventCreated(eventTitle(event), event.channelId, unix(first.startsAt));
    const answer: EventSaveResult = {
      ...(await result(event, message)),
      event: await apiEvent(event),
      announcedKept: null,
    };
    return c.json(answer);
  });

  app.put(
    '/api/admin/events/:id',
    zValidator('param', eventParam, invalidHook),
    zValidator('json', eventUpdateBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const rec = await eventFor(actor, Number(c.req.valid('param').id), 'manage');
      const body = c.req.valid('json');
      const { summary, announced } = await services().service.update(
        actor,
        rec.event.id,
        {
          name: body.name,
          emoji: body.emoji,
          durationMinutes: body.durationMinutes,
          reminderOffsetsMin: body.reminderOffsets,
          postAheadHours: body.postAheadHours,
          mentionRole: body.mentionRole,
          rsvpOptions: body.rsvpOptions,
          schedule: body.schedule && {
            startsAt: new Date(body.schedule.startsAt),
            recurrence: botRecurrence(body.schedule.recurrence),
          },
        },
        deps.now(),
      );
      const { event, next } = summary;
      const message = eventsStrings.eventUpdated(eventTitle(event), next ? unix(next.startsAt) : null);
      const answer: EventSaveResult = {
        ...(await result(event, message)),
        event: await apiEvent(event),
        // Moved by the new schedule, the occurrence already announced stays: the web offers to cancel it.
        announcedKept: announced ? toApiOccurrence(event, announced) : null,
      };
      return c.json(answer);
    },
  );

  app.post(
    '/api/admin/events/:id/pause',
    zValidator('param', eventParam, invalidHook),
    zValidator('json', emptyBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const rec = await eventFor(actor, Number(c.req.valid('param').id), 'manage');
      const event = await services().service.pause(actor, rec.event.id);
      const answer: EventStatusResult = {
        ...(await result(event, eventsStrings.paused(eventTitle(event)))),
        event: await apiEvent(event),
        next: null,
      };
      return c.json(answer);
    },
  );

  app.post(
    '/api/admin/events/:id/resume',
    zValidator('param', eventParam, invalidHook),
    zValidator('json', emptyBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const rec = await eventFor(actor, Number(c.req.valid('param').id), 'manage');
      const { event, next } = await services().service.resume(actor, rec.event.id, deps.now());
      const message = eventsStrings.resumed(eventTitle(event), next ? unix(next.startsAt) : null);
      const answer: EventStatusResult = {
        ...(await result(event, message)),
        event: await apiEvent(event),
        next: next ? toApiOccurrence(event, next) : null,
      };
      return c.json(answer);
    },
  );

  app.post(
    '/api/admin/events/:id/skip-next',
    zValidator('param', eventParam, invalidHook),
    zValidator('json', emptyBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const rec = await eventFor(actor, Number(c.req.valid('param').id), 'manage');
      const { event, skipped, next } = await services().service.skipNext(actor, rec.event.id, deps.now());
      const message = eventsStrings.skipped(
        eventTitle(event),
        unix(skipped),
        next ? unix(next.startsAt) : null,
      );
      return c.json(await result(event, message));
    },
  );

  app.post(
    '/api/admin/events/:id/occurrences/:occurrenceId/cancel',
    zValidator('param', eventOccurrenceParam, invalidHook),
    zValidator('json', emptyBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const { id, occurrenceId } = c.req.valid('param');
      const rec = await eventFor(actor, Number(id), 'manage');
      const { event, skipped, next } = await services().service.cancelOccurrence(
        actor,
        rec.event.id,
        Number(occurrenceId),
        deps.now(),
      );
      const message = eventsStrings.skipped(
        eventTitle(event),
        unix(skipped),
        next ? unix(next.startsAt) : null,
      );
      return c.json(await result(event, message));
    },
  );

  app.delete('/api/admin/events/:id', zValidator('param', eventParam, invalidHook), async (c) => {
    const { actor } = c.var.staff;
    const rec = await eventFor(actor, Number(c.req.valid('param').id), 'manage');
    const event = await services().service.remove(actor, rec.event.id);
    return c.json(await result(event, eventsStrings.deleted(eventTitle(event))));
  });
}
