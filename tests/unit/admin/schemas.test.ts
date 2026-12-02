import { describe, expect, it } from 'vitest';
import {
  activityQuery,
  addBody,
  attendanceQuery,
  diplomatParam,
  discordUsersQuery,
  eventCreateBody,
  eventsQuery,
  eventUpdateBody,
  markParam,
  memberParam,
  membersQuery,
  sessionParam,
} from '../../../src/modules/admin/api/schemas.ts';
import { testIdentity } from '../../helpers/people.ts';

describe('the schemas of the members API', () => {
  it('reads the members list with its defaults', () => {
    expect(membersQuery.parse({})).toEqual({ status: 'approved', filter: 'all', sort: 'rank', dir: 'desc' });
    expect(membersQuery.safeParse({ filter: 'R6' }).success).toBe(false);
    expect(membersQuery.safeParse({ q: 'x'.repeat(65) }).success).toBe(false);
  });

  it('wants at least 2 characters to search the server', () => {
    const short = discordUsersQuery.safeParse({ q: ' a ' });
    expect(short.success).toBe(false);
    expect(short.error?.issues[0]?.message).toBe('Type at least 2 characters.');
    expect(discordUsersQuery.parse({ q: ' fr ' })).toEqual({ q: 'fr' });
  });

  it('takes Add member only with a Discord user id, a rank and an alliance or null', () => {
    const body = { userId: '300000000000000009', fid: '460987654', rank: 'R1', allianceId: null };
    expect(addBody.parse(body)).toEqual(body);
    expect(addBody.safeParse({ ...body, userId: 'frostbite_new' }).error?.issues[0]?.message).toBe(
      'Not a Discord user.',
    );
    expect(addBody.safeParse({ ...body, extra: 1 }).success).toBe(false);
    expect(sessionParam.safeParse({ sessionId: 'not-a-uuid' }).success).toBe(false);
  });

  it('takes a member by the uuid of the identity, in the canonical lower case', () => {
    const id = testIdentity('300000000000000001');
    expect(memberParam.parse({ id })).toEqual({ id });
    expect(memberParam.parse({ id: id.toUpperCase() })).toEqual({ id });
    expect(memberParam.safeParse({ id: '300000000000000001' }).error?.issues[0]?.message).toBe(
      'Not a valid id.',
    );
    expect(activityQuery.parse({ actor: id.toUpperCase() })).toMatchObject({ actor: id });
    expect(activityQuery.parse({ actor: 'system' })).toMatchObject({ actor: 'system' });
    expect(activityQuery.safeParse({ actor: '200000000000000002' }).success).toBe(false);
  });

  it('takes a Diplomat change only for a Discord user id', () => {
    expect(diplomatParam.parse({ userId: '300000000000000020' })).toEqual({ userId: '300000000000000020' });
    expect(diplomatParam.safeParse({ userId: 'zed' }).error?.issues[0]?.message).toBe('Not a Discord user.');
  });
});

describe('the schemas of the events API', () => {
  const body = {
    name: 'Bear Trap 1',
    emoji: '🐻',
    durationMinutes: 30,
    reminderOffsets: [30, 10, 0],
    postAheadHours: 24,
    mentionRole: true,
    rsvpOptions: ['Yes', 'No', 'Maybe'],
    allianceId: '1',
    presetKey: 'bear-trap-1',
    startsAt: '2026-12-01T18:00:00.000Z',
    recurrence: { kind: 'every_n_days', days: 2 },
  };

  it('takes the shape of an event and leaves its rules to the service', () => {
    expect(eventCreateBody.parse(body)).toEqual(body);
    // Out of the rules of the catalog but in the shape: EventService answers with its message.
    expect(eventCreateBody.safeParse({ ...body, durationMinutes: 5000, rsvpOptions: [] }).success).toBe(true);
    expect(eventCreateBody.safeParse({ ...body, extra: 1 }).success).toBe(false);
    expect(eventCreateBody.safeParse({ ...body, recurrence: { kind: 'every_n_days' } }).success).toBe(false);
    expect(eventCreateBody.safeParse({ ...body, rsvpOptions: Array(9).fill('A') }).success).toBe(false);
    expect(eventCreateBody.safeParse({ ...body, startsAt: '2026-12-01' }).error?.issues[0]?.message).toBe(
      'Not a valid time.',
    );
    const fields = {
      name: body.name,
      emoji: body.emoji,
      durationMinutes: body.durationMinutes,
      reminderOffsets: body.reminderOffsets,
      postAheadHours: body.postAheadHours,
      mentionRole: body.mentionRole,
      rsvpOptions: body.rsvpOptions,
    };
    expect(eventUpdateBody.parse({ ...fields, schedule: null })).toEqual({ ...fields, schedule: null });
    expect(
      eventUpdateBody.safeParse({
        ...fields,
        schedule: { startsAt: body.startsAt, recurrence: { kind: 'weekly', weekdays: [2] } },
      }).success,
    ).toBe(true);
  });

  it('reads the filters of the lists with their defaults', () => {
    expect(eventsQuery.parse({})).toEqual({ status: 'all' });
    expect(eventsQuery.parse({ alliance: 'state' })).toEqual({ alliance: 'state', status: 'all' });
    expect(eventsQuery.safeParse({ alliance: 'ELM' }).success).toBe(false);
    expect(attendanceQuery.parse({})).toEqual({ period: '4w' });
    expect(attendanceQuery.safeParse({ period: '12w' }).success).toBe(false);
    const member = testIdentity('300000000000000001');
    expect(markParam.safeParse({ occurrenceId: '7', memberId: member }).success).toBe(true);
    expect(markParam.safeParse({ occurrenceId: 'x', memberId: member }).success).toBe(false);
    expect(markParam.safeParse({ occurrenceId: '7', memberId: '300000000000000001' }).success).toBe(false);
  });
});
