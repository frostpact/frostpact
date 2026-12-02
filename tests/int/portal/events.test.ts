import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { events as eventRows } from '../../../src/core/db/schema.ts';
import { eq } from 'drizzle-orm';
import type { NewEvent } from '../../../src/modules/events/types.ts';
import type {
  PortalEvent,
  PortalEvents,
  PortalMe,
  RsvpResult,
} from '../../../src/modules/portal/api/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type Env = Awaited<ReturnType<typeof setup>>;

/** Sasha (ELM), Nadia (OAK) and Mirek (ELM, waiting), with the events channels linked. */
async function setup(over: Parameters<typeof chatEnv>[1] = {}) {
  const e = await chatEnv(db, over);
  await e.link('elm-events');
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const nadia = await e.approved('nadia', 'R2', '411111121', e.oak);
  const mirek = await portalPerson(db, 'mirek');
  await e.members.submitRequest(
    mirek.id,
    e.elm.id,
    lookedUp('411111122', { nickname: 'Mirek' }),
    e.clock.now,
  );
  const cookies = {
    sasha: await e.portalCookie(sasha.id),
    nadia: await e.portalCookie(nadia.id),
    mirek: await e.portalCookie(mirek.id),
  };
  return { ...e, sasha, nadia, mirek, cookies };
}

/** An event with an occurrence at `startsAt`, announced when it is due now (the jobs run). */
async function seed(e: Env, over: Partial<NewEvent>, startsAt: Date) {
  const input: NewEvent = {
    allianceId: e.elm.id,
    presetKey: null,
    name: 'Bear Trap',
    emoji: '🐻',
    recurrence: { kind: 'once' },
    startsAt,
    durationMinutes: 30,
    reminderOffsetsMin: [10],
    postAheadHours: 24,
    mentionRole: false,
    rsvpOptions: ['Yes', 'No', 'Maybe'],
    ...over,
  };
  const event = await e.eventRepo.insertEvent({
    ...input,
    channelId: (await e.setup.channelId('events', input.allianceId)) ?? '',
    createdBy: testIdentity('seed'),
  });
  const occurrence = await e.occurrences.schedule(event, startsAt, e.clock.now);
  await e.run(e.clock.now);
  const [after] = (await e.eventRepo.occurrences(event.id)).filter((o) => o.id === occurrence.id);
  if (!after) throw new Error('no occurrence');
  return { event, occurrence: after };
}

async function world(e: Env) {
  const now = e.clock.now.getTime();
  const bear = await seed(e, { recurrence: { kind: 'weekly', weekdays: [2] } }, new Date(now + 2 * HOUR));
  const svs = await seed(e, { name: 'SvS', emoji: '⚔️', allianceId: null }, new Date(now + 3 * DAY));
  const oakTrap = await seed(e, { name: 'Oakwood', allianceId: e.oak.id }, new Date(now + 3 * HOUR));
  const canyon = await e.eventRepo.insertEvent({
    allianceId: e.elm.id,
    presetKey: null,
    name: 'Canyon',
    emoji: '🏔️',
    recurrence: { kind: 'once' },
    startsAt: new Date(now + DAY),
    durationMinutes: 30,
    reminderOffsetsMin: [],
    postAheadHours: 24,
    mentionRole: false,
    rsvpOptions: ['Yes'],
    channelId: (await e.setup.channelId('events', e.elm.id)) ?? '',
    createdBy: testIdentity('seed'),
  });
  await db.update(eventRows).set({ status: 'paused' }).where(eq(eventRows.id, canyon.id));
  const skipped = await e.eventRepo.insertEvent({
    allianceId: e.elm.id,
    presetKey: null,
    name: 'Skipped',
    emoji: '⏭️',
    recurrence: { kind: 'once' },
    startsAt: new Date(now + 4 * HOUR),
    durationMinutes: 30,
    reminderOffsetsMin: [],
    postAheadHours: 24,
    mentionRole: false,
    rsvpOptions: ['Yes'],
    channelId: (await e.setup.channelId('events', e.elm.id)) ?? '',
    createdBy: testIdentity('seed'),
  });
  await e.eventRepo.upsertOccurrence(skipped.id, new Date(now + 4 * HOUR), 'skipped');
  const old = await seed(e, { name: 'Old' }, new Date(now - 3 * HOUR));
  await e.eventRepo.closeOccurrence(old.occurrence.id, 'done');
  return { bear, svs, oakTrap, old };
}

const list = async (e: Env, cookie: string) => {
  const res = await e.portalGet('/api/portal/events', cookie);
  return { status: res.status, body: (await res.json()) as PortalEvents };
};
const answer = async (e: Env, cookie: string, id: number | string, body: unknown) => {
  const res = await e.portalSend('PUT', `/api/portal/occurrences/${id}/rsvp`, body, cookie);
  return {
    status: res.status,
    body: (await res.json()) as RsvpResult & { error?: { code: string; key?: string } },
  };
};

describe('events', () => {
  it('lists the open occurrences of the alliance and of the state, soonest first', async () => {
    const e = await setup();
    const w = await world(e);
    const { status, body } = await list(e, e.cookies.sasha);
    expect(status).toBe(200);
    expect(body.events.map((x) => x.name)).toEqual(['Bear Trap', 'SvS']);
    const [bear, svs] = body.events as [PortalEvent, PortalEvent];
    expect(bear).toEqual({
      occurrenceId: String(w.bear.occurrence.id),
      eventId: String(w.bear.event.id),
      name: 'Bear Trap',
      emoji: '🐻',
      allianceTag: 'ELM',
      startsAt: w.bear.occurrence.startsAt.toISOString(),
      durationMinutes: 30,
      recurrence: { kind: 'weekly', weekdays: [2] },
      status: 'posted',
      answersFrom: null,
      options: ['Yes', 'No', 'Maybe'],
      counts: [0, 0, 0],
      mine: null,
    });
    expect(svs).toMatchObject({
      status: 'scheduled',
      allianceTag: null,
      answersFrom: new Date(w.svs.occurrence.startsAt.getTime() - DAY).toISOString(),
    });
    const nadia = await list(e, e.cookies.nadia);
    expect(nadia.body.events.map((x) => x.name)).toEqual(['Oakwood', 'SvS']);
  });

  it('answers, redraws the announcement and lets the person change the answer', async () => {
    const e = await setup();
    const w = await world(e);
    const first = await answer(e, e.cookies.sasha, w.bear.occurrence.id, { option: 0 });
    expect(first.status).toBe(200);
    expect(first.body.event).toMatchObject({ mine: 'Yes', counts: [1, 0, 0] });
    const message = e.gw.messages.get(w.bear.occurrence.messageId ?? '');
    const fields = message?.payload.embeds?.[0]?.toJSON().fields;
    expect(fields?.find((f) => f.name === 'Yes')?.value).toBe('1');
    const second = await answer(e, e.cookies.sasha, w.bear.occurrence.id, { option: 1 });
    expect(second.body.event).toMatchObject({ mine: 'No', counts: [0, 1, 0] });
  });

  it('refuses what RsvpService refuses, and what is not valid', async () => {
    const e = await setup();
    const w = await world(e);
    const closed = await answer(e, e.cookies.sasha, w.svs.occurrence.id, { option: 0 });
    expect([closed.status, closed.body.error?.key]).toEqual([422, 'events.closed']);
    const done = await answer(e, e.cookies.sasha, w.old.occurrence.id, { option: 0 });
    expect([done.status, done.body.error?.key]).toEqual([422, 'events.closed']);
    const unknown = await answer(e, e.cookies.sasha, w.bear.occurrence.id, { option: 3 });
    expect([unknown.status, unknown.body.error?.key]).toEqual([422, 'events.unknownOption']);
    expect((await answer(e, e.cookies.sasha, w.bear.occurrence.id, { option: 9 })).status).toBe(400);
    expect((await answer(e, e.cookies.sasha, w.bear.occurrence.id, { option: 0, x: 1 })).status).toBe(400);
    // The edges of the input: a negative or a fractional option, and ids that are not 1-9 digits.
    expect((await answer(e, e.cookies.sasha, w.bear.occurrence.id, { option: -1 })).status).toBe(400);
    expect((await answer(e, e.cookies.sasha, w.bear.occurrence.id, { option: 1.5 })).status).toBe(400);
    for (const id of ['abc', '-1', '1e3', '1234567890']) {
      expect((await answer(e, e.cookies.sasha, id, { option: 0 })).status, id).toBe(400);
    }
    // Another alliance and an id that does not exist look the same.
    const other = await answer(e, e.cookies.sasha, w.oakTrap.occurrence.id, { option: 0 });
    const none = await answer(e, e.cookies.sasha, 999999, { option: 0 });
    expect([other.status, none.status]).toEqual([404, 404]);
    expect(other.body).toEqual(none.body);
  });

  it('is for approved members only', async () => {
    const e = await setup();
    const w = await world(e);
    expect((await list(e, e.cookies.mirek)).status).toBe(403);
    expect((await answer(e, e.cookies.mirek, w.bear.occurrence.id, { option: 0 })).status).toBe(403);
  });

  it('is 404 without the events module, and the `me` route agrees', async () => {
    const off = await setup({ events: null });
    expect((await off.portalGet('/api/portal/events', off.cookies.sasha)).status).toBe(404);
    expect((await answer(off, off.cookies.sasha, 1, { option: 0 })).status).toBe(404);
    const me = (await (await off.portalGet('/api/portal/me', off.cookies.sasha)).json()) as PortalMe;
    expect(me.modules.events).toBe(false);
  });

  it('lets a silenced person answer', async () => {
    const e = await setup();
    const w = await world(e);
    await e.approvedPersona('dax', 'R4', '411111130');
    const dax = await e.portalCookie(testIdentity(PERSONAS.dax.id));
    const res = await e.portalSend(
      'PUT',
      `/api/portal/people/${e.sasha.id}/silence`,
      { minutes: 60, reason: 'noise' },
      dax,
    );
    expect(res.status).toBe(200);
    const done = await answer(e, e.cookies.sasha, w.bear.occurrence.id, { option: 2 });
    expect(done.body.event).toMatchObject({ mine: 'Maybe' });
  });
});
