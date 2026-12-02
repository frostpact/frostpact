import { eventOccurrences, eventRsvps } from '../../../src/core/db/schema.ts';
import type { Db } from '../../../src/core/db/client.ts';
import type { AdminDeps } from '../../../src/modules/admin/deps.ts';
import type { NewEvent } from '../../../src/modules/events/types.ts';
import { testIdentity } from '../../helpers/people.ts';
import { adminEnv, NOW, PERSONAS } from './adminEnv.ts';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const at = (ms: number) => new Date(NOW.getTime() + ms);

/** The fake snowflakes of the people (FakeGateway); testIdentity(ID.x) is the identity the bot stores. */
export const ID = {
  vik: PERSONAS.vik.id,
  dax: PERSONAS.dax.id,
  mira: PERSONAS.mira.id,
  ana: '300000000000000001',
  bo: '300000000000000002',
  nia: '300000000000000006',
};

/**
 * The events of the panel's tests, with NOW on Tuesday 24 Nov 15:00 UTC. ELM: Vik R5, Dax
 * R4, Ana R3, Bo R2; OAK: Mira R4, Nia R2; all members for 30 days. Events:
 * - `bear` (ELM, every 2 days at 18:00 from 18 Nov): three ended (18, 20, 22 Nov; on the 22nd Ana Yes, Bo No) and
 *   the one of today at 18:00 scheduled;
 * - `svs` (state, every 7 days at 12:00 from 21 Nov): ended on the 21st (Ana Yes, Nia Yes), scheduled on the 28th;
 * - `oakTrap` (OAK, once on 27 Nov at 20:00), scheduled;
 * - `canyon` (ELM, once on 1 Dec, paused), without occurrences.
 */
export async function eventsSeeded(db: Db, over: Partial<AdminDeps> = {}) {
  const e = await adminEnv(db, over);
  const since = at(-30 * DAY);
  await e.approved(ID.vik, e.elm.id, 'R5', '411111100', { nickname: 'VikMain' }, since);
  await e.approved(ID.dax, e.elm.id, 'R4', '411111110', { nickname: 'DaxMain' }, since);
  await e.approved(ID.ana, e.elm.id, 'R3', '411111111', { nickname: 'Ana' }, since);
  await e.approved(ID.bo, e.elm.id, 'R2', '411111112', { nickname: 'Bo' }, since);
  await e.approved(ID.mira, e.oak.id, 'R4', '411111120', { nickname: 'MiraMain' }, since);
  await e.approved(ID.nia, e.oak.id, 'R2', '411111116', { nickname: 'Nia' }, since);
  const event = async (input: Partial<NewEvent> & Pick<NewEvent, 'name' | 'allianceId' | 'startsAt'>) =>
    e.eventRepo.insertEvent({
      presetKey: null,
      emoji: '🐻',
      recurrence: { kind: 'once' },
      durationMinutes: 30,
      reminderOffsetsMin: [30, 10, 0],
      postAheadHours: 24,
      mentionRole: true,
      rsvpOptions: ['Yes', 'No', 'Maybe'],
      ...input,
      channelId: (await e.setup.channelId('events', input.allianceId)) ?? '',
      createdBy: testIdentity(ID.vik),
    });
  const occurrence = async (eventId: number, startsAt: Date, status: 'scheduled' | 'done' | 'posted') => {
    const [row] = await db
      .insert(eventOccurrences)
      .values({
        eventId,
        startsAt,
        status,
        ...(status !== 'scheduled' && {
          messageId: `m-${eventId}-${startsAt.getTime()}`,
          rsvpOptions: ['Yes', 'No', 'Maybe'],
        }),
      })
      .returning();
    if (!row) throw new Error('no occurrence');
    return row.id;
  };
  const answer = (occurrenceId: number, name: string, option: string) =>
    db.insert(eventRsvps).values({ occurrenceId, identityId: testIdentity(name), option, updatedAt: NOW });
  const today18 = at(3 * HOUR);
  const bear = await event({
    name: 'Bear Trap 1',
    allianceId: e.elm.id,
    recurrence: { kind: 'every_n_days', intervalDays: 2 },
    startsAt: at(-6 * DAY + 3 * HOUR),
  });
  const bearDone = [];
  for (const days of [6, 4, 2]) bearDone.push(await occurrence(bear.id, at(-days * DAY + 3 * HOUR), 'done'));
  const bearLast = bearDone[2] ?? 0;
  await answer(bearLast, ID.ana, 'Yes');
  await answer(bearLast, ID.bo, 'No');
  const bearNext = await occurrence(bear.id, today18, 'scheduled');
  const svs = await event({
    name: 'SvS',
    emoji: '⚔️',
    allianceId: null,
    recurrence: { kind: 'every_n_days', intervalDays: 7 },
    startsAt: at(-3 * DAY - 3 * HOUR),
  });
  const svsDone = await occurrence(svs.id, at(-3 * DAY - 3 * HOUR), 'done');
  await answer(svsDone, ID.ana, 'Yes');
  await answer(svsDone, ID.nia, 'Yes');
  const svsNext = await occurrence(svs.id, at(4 * DAY - 3 * HOUR), 'scheduled');
  const oakTrap = await event({
    name: 'Oakwood Trap',
    allianceId: e.oak.id,
    startsAt: at(3 * DAY + 5 * HOUR),
  });
  const oakNext = await occurrence(oakTrap.id, at(3 * DAY + 5 * HOUR), 'scheduled');
  const canyon = await e.eventRepo.updateEvent(
    (await event({ name: 'Canyon Clash', allianceId: e.elm.id, startsAt: at(7 * DAY) })).id,
    { status: 'paused' },
  );
  if (!canyon) throw new Error('no canyon');
  const error = async (res: Response) =>
    ((await res.json()) as { error: { code: string; message: string } }).error;
  return {
    ...e,
    event,
    occurrence,
    answer,
    bear,
    bearDone,
    bearNext,
    svs,
    svsDone,
    svsNext,
    oakTrap,
    oakNext,
    canyon,
    error,
  };
}
