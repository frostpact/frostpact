import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { events } from '../../../src/core/db/schema.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { attendanceEmbed } from '../../../src/modules/events/render.ts';
import { attendanceCsv, RsvpService } from '../../../src/modules/events/rsvpService.ts';
import { eventsStrings as s } from '../../../src/modules/events/strings.ts';
import { UserDataRegistry } from '../../../src/core/userData.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { DAY, eventsEnv, FIRST, HOUR, NOW, plus } from '../helpers/eventsEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { personOf, testIdentity, portalPerson } from '../../helpers/people.ts';
import { eventRsvps } from '../../../src/core/db/schema.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/** An ELM Bear Trap whose first occurrence is announced. */
async function announced() {
  const env = await eventsEnv(db);
  const rsvp = new RsvpService(env.bot.deps, env.bot.occurrences);
  const event = await env.seed();
  await env.run(plus(FIRST, -24 * HOUR));
  const [occurrence] = await env.eventRepo.occurrences(event.id);
  if (!occurrence?.messageId) throw new Error('not announced');
  return { env, rsvp, event, occurrence, messageId: occurrence.messageId };
}

describe('RsvpService', () => {
  it('keeps one answer per user and shows the counts in the announcement', async () => {
    const { env, rsvp, occurrence, messageId } = await announced();
    expect(await rsvp.answer(testIdentity('a'), occurrence.id, 0, NOW)).toBe('Yes');
    await rsvp.answer(testIdentity('b'), occurrence.id, 2, NOW);
    await rsvp.answer(testIdentity('a'), occurrence.id, 1, NOW);
    const fields = env.gw.messages.get(messageId)?.payload.embeds?.[0]?.toJSON().fields;
    expect(fields?.map((f) => [f.name, f.value])).toEqual([
      ['Yes', '0'],
      ['No', '1'],
      ['Maybe', '1'],
    ]);
  });

  it('keeps the answers an announcement was posted with, whatever the event says later', async () => {
    const { env, rsvp, event, occurrence, messageId } = await announced();
    expect((await env.eventRepo.getOccurrence(occurrence.id))?.rsvpOptions).toEqual(['Yes', 'No', 'Maybe']);
    await db
      .update(events)
      .set({ rsvpOptions: ['Going', 'Not going'] })
      .where(eq(events.id, event.id));
    // The button pressed is the third one of the message: Maybe, not an option of the new list.
    expect(await rsvp.answer(testIdentity('a'), occurrence.id, 2, NOW)).toBe('Maybe');
    const payload = env.gw.messages.get(messageId)?.payload;
    expect(payload?.embeds?.[0]?.toJSON().fields?.map((f) => [f.name, f.value])).toEqual([
      ['Yes', '0'],
      ['No', '0'],
      ['Maybe', '1'],
    ]);
    const attendance = await rsvp.attendance(actorOf(4, env.elm.id), occurrence.id);
    expect(
      attendanceEmbed(attendance)
        .toJSON()
        .fields?.map((f) => f.name),
    ).toEqual(['Yes (0)', 'No (0)', 'Maybe (1)']);
  });

  it('accepts answers only while the announcement is open', async () => {
    const { env, rsvp, event, occurrence } = await announced();
    await expect(rsvp.answer(testIdentity('a'), occurrence.id, 7, NOW)).rejects.toThrow(
      coreStrings.unknownInteraction,
    );
    await env.run(plus(FIRST, HOUR));
    await expect(rsvp.answer(testIdentity('a'), occurrence.id, 0, NOW)).rejects.toThrow(s.eventClosed);
    const next = (await env.eventRepo.occurrences(event.id)).find((o) => o.status === 'scheduled');
    await expect(rsvp.answer(testIdentity('a'), next?.id ?? 0, 0, NOW)).rejects.toThrow(s.eventClosed);
  });

  it('refuses with a key the portal can translate', async () => {
    const { env, rsvp, event, occurrence } = await announced();
    const keyOf = async (work: Promise<unknown>) => {
      const err = await work.catch((x: unknown) => x);
      expect(err).toBeInstanceOf(UserFacingError);
      return (err as UserFacingError).detail?.key;
    };
    expect(await keyOf(rsvp.answer(testIdentity('a'), occurrence.id, 7, NOW))).toBe('events.unknownOption');
    await env.run(plus(FIRST, HOUR));
    expect(await keyOf(rsvp.answer(testIdentity('a'), occurrence.id, 0, NOW))).toBe('events.closed');
    await expect(rsvp.answer(testIdentity('a'), occurrence.id, 0, NOW)).rejects.toThrow(s.eventClosed);
    const next = (await env.eventRepo.occurrences(event.id)).find((o) => o.status === 'scheduled');
    expect(await keyOf(rsvp.answer(testIdentity('a'), next?.id ?? 0, 0, NOW))).toBe('events.closed');
  });

  it('exports every answer to CSV, sorted by answer, with the names on the server', async () => {
    const { env, rsvp, occurrence } = await announced();
    env.gw.addMember('a', { displayName: 'Alpha, the first' });
    env.gw.addMember('b', { displayName: '=cmd' });
    await rsvp.answer(testIdentity('c'), occurrence.id, 2, new Date('2026-11-30T11:00:00Z'));
    await rsvp.answer(testIdentity('a'), occurrence.id, 0, new Date('2026-11-30T11:01:00Z'));
    await rsvp.answer(testIdentity('b'), occurrence.id, 0, new Date('2026-11-30T11:02:00Z'));
    const attendance = await rsvp.attendance(actorOf(4, env.elm.id), occurrence.id);
    expect(attendanceCsv(attendance).split('\r\n')).toEqual([
      'user_id,display_name,answer,answered_at_utc',
      'a,"Alpha, the first",Yes,2026-11-30T11:01:00.000Z',
      "b,'=cmd,Yes,2026-11-30T11:02:00.000Z",
      'c,c,Maybe,2026-11-30T11:00:00.000Z',
      '',
    ]);
  });

  it('shows the attendance to the staff only, and to every R4+ for state events', async () => {
    const { env, rsvp, occurrence } = await announced();
    await expect(rsvp.attendance(actorOf(1, env.elm.id), occurrence.id)).rejects.toThrow(
      coreStrings.noPermission,
    );
    await expect(rsvp.attendance(actorOf(5, env.abc.id), occurrence.id)).rejects.toThrow(
      coreStrings.noPermission,
    );
    const state = await env.seed({ allianceId: null, name: 'State vs State', startsAt: plus(FIRST, HOUR) });
    await env.run(plus(FIRST, -23 * HOUR));
    const [stateOccurrence] = await env.eventRepo.occurrences(state.id);
    await expect(rsvp.attendance(actorOf(4, env.abc.id), stateOccurrence?.id ?? 0)).resolves.toMatchObject({
      entries: [],
    });
    await expect(rsvp.attendance(actorOf(1, env.abc.id), stateOccurrence?.id ?? 0)).rejects.toThrow(
      coreStrings.noPermission,
    );
  });

  it('shows a person with Discord as today: a mention in the embed, the snowflake in the CSV', async () => {
    const { env, rsvp, occurrence } = await announced();
    const u1 = personOf('u1');
    await env.memberOf(u1, env.elm.id, 'Nick One');
    await rsvp.answer(u1.id, occurrence.id, 0, NOW);
    const attendance = await rsvp.attendance(actorOf(4, env.elm.id), occurrence.id);
    expect(attendanceEmbed(attendance).toJSON().fields?.[0]?.value).toBe('<@u1>');
    expect(attendanceCsv(attendance).split('\r\n')[1]).toMatch(/^u1,/);
  });

  it('shows a person without Discord by nickname, keeps them off Discord, and exports the uuid', async () => {
    const { env, rsvp, occurrence, messageId } = await announced();
    const portal = await portalPerson(db, 'web-1');
    await env.memberOf(portal, env.elm.id, 'Portal Nick');
    await rsvp.answer(portal.id, occurrence.id, 0, new Date('2026-11-30T11:00:00Z'));
    const [row] = await db.select().from(eventRsvps);
    expect(row).toMatchObject({ identityId: portal.id, option: 'Yes' });
    const attendance = await rsvp.attendance(actorOf(4, env.elm.id), occurrence.id);
    expect(attendance.entries).toMatchObject([
      { identityId: portal.id, discordUserId: null, displayName: 'Portal Nick', option: 'Yes' },
    ]);
    expect(attendanceEmbed(attendance).toJSON().fields?.[0]?.value).toBe('**Portal Nick**');
    expect(attendanceCsv(attendance).split('\r\n')[1]).toBe(
      `${portal.id},Portal Nick,Yes,2026-11-30T11:00:00.000Z`,
    );
    // Nothing for them reaches Discord: no direct message, and the announcement carries no mention of them.
    expect(env.gw.dms).toEqual([]);
    expect(
      JSON.stringify(env.gw.messages.get(messageId)?.payload.embeds?.map((e) => e.toJSON())),
    ).not.toContain(portal.id);
  });

  it('shows "Portal member", never the uuid, for an answer from someone with no account and no Discord', async () => {
    // A person without Discord who answered and then used Delete my data: the answer stays, the account is gone.
    const { env, rsvp, occurrence } = await announced();
    const portal = await portalPerson(db, 'web-2');
    await rsvp.answer(portal.id, occurrence.id, 1, new Date('2026-11-30T11:00:00Z'));
    const attendance = await rsvp.attendance(actorOf(4, env.elm.id), occurrence.id);
    expect(attendance.entries[0]?.displayName).toBe('Portal member');
    const embed = JSON.stringify(attendanceEmbed(attendance).toJSON());
    expect(embed).toContain('**Portal member**');
    expect(embed).not.toContain(portal.id);
    // The CSV keeps the uuid as the user_id of the row.
    expect(attendanceCsv(attendance).split('\r\n')[1]).toBe(
      `${portal.id},Portal member,No,2026-11-30T11:00:00.000Z`,
    );
  });

  it('deletes the answers of a person to past and open occurrences, and redraws the open announcement', async () => {
    const { env, rsvp, event, occurrence, messageId } = await announced();
    const leaving = (await portalPerson(db, 'leaving')).id;
    const staying = (await portalPerson(db, 'staying')).id;
    await rsvp.answer(leaving, occurrence.id, 0, NOW);
    await rsvp.answer(staying, occurrence.id, 0, NOW);
    // The first occurrence is over, the second one is announced.
    await env.run(plus(FIRST, DAY + 12 * HOUR));
    const occurrences = await env.eventRepo.occurrences(event.id);
    const open = occurrences.find((o) => o.status === 'posted');
    if (!open?.messageId) throw new Error('no open occurrence');
    expect((await env.eventRepo.getOccurrence(occurrence.id))?.status).not.toBe('posted');
    await rsvp.answer(leaving, open.id, 1, NOW);
    await rsvp.answer(staying, open.id, 1, NOW);
    const counts = (id: string) =>
      env.gw.messages
        .get(id)
        ?.payload.embeds?.[0]?.toJSON()
        .fields?.map((f) => f.value);
    expect(counts(open.messageId)).toEqual(['0', '2', '0']);

    const userData = new UserDataRegistry();
    userData.onErase('events', (identityId) => rsvp.eraseAnswers(identityId));
    expect(await userData.erase(leaving, env.logger)).toEqual([]);

    const rows = await db.select().from(eventRsvps);
    expect(rows.map((r) => [r.occurrenceId, r.identityId]).sort()).toEqual(
      [
        [occurrence.id, staying],
        [open.id, staying],
      ].sort(),
    );
    expect(counts(open.messageId)).toEqual(['0', '1', '0']);
    // The announcement that is over is not redrawn: it stays as it was closed.
    expect(counts(messageId)).toEqual(['2', '0', '0']);
  });

  it('keeps deleting when Discord refuses to redraw the announcement', async () => {
    const { env, rsvp, occurrence, messageId } = await announced();
    const leaving = (await portalPerson(db, 'leaving')).id;
    await rsvp.answer(leaving, occurrence.id, 0, NOW);
    env.gw.messages.delete(messageId);
    await expect(rsvp.eraseAnswers(leaving)).resolves.toBeUndefined();
    expect(await db.select().from(eventRsvps)).toEqual([]);
  });
});
