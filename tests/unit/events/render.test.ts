import { describe, expect, it } from 'vitest';
import {
  announcement,
  announcementView,
  attendanceEmbed,
  attendanceFileName,
  eventCard,
  eventList,
  LIST_MAX,
  reminder,
} from '../../../src/modules/events/render.ts';
import { eventsStrings as s } from '../../../src/modules/events/strings.ts';
import type { EventRow, OccurrenceRow } from '../../../src/modules/events/types.ts';
import { customIdsOf } from '../../fakes/payload.ts';
import { testIdentity } from '../../helpers/people.ts';

const START = new Date('2026-12-01T18:00:00Z');
const U = Math.floor(START.getTime() / 1000);

const event = (overrides: Partial<EventRow> = {}): EventRow => ({
  id: 7,
  allianceId: 1,
  presetKey: 'bear-trap-1',
  name: 'Bear Trap 1',
  emoji: '🐻',
  recurrence: { kind: 'every_n_days', intervalDays: 2 },
  anchorAt: START,
  durationMinutes: 30,
  reminderOffsetsMin: [30, 10, 0],
  postAheadHours: 24,
  mentionRole: true,
  rsvpOptions: ['Yes', 'No', 'Maybe'],
  channelId: 'events-ch',
  status: 'active',
  createdBy: testIdentity('u1'),
  ...overrides,
});

const occurrence = (overrides: Partial<OccurrenceRow> = {}): OccurrenceRow => ({
  id: 12,
  eventId: 7,
  startsAt: START,
  messageId: 'm1',
  reminderMessageIds: [],
  rsvpOptions: null,
  status: 'posted',
  ...overrides,
});

interface EmbedJson {
  title?: string;
  description?: string;
  fields?: { name: string; value: string }[];
  footer?: { text: string };
}
const embedOf = (payload: { embeds?: { toJSON(): unknown }[] }) =>
  (payload.embeds?.[0]?.toJSON() ?? {}) as EmbedJson;

const person = (name: string) => ({ identityId: testIdentity(name), discordUserId: name });

describe('announcement', () => {
  it('shows the time, the duration, the answers so far and one button per answer', () => {
    const counts = new Map([
      ['Yes', 3],
      ['Maybe', 1],
    ]);
    const payload = announcement(announcementView(event(), occurrence(), counts));
    const embed = embedOf(payload);
    expect(embed.title).toBe('🐻 Bear Trap 1');
    expect(embed.description).toBe(`🕒 <t:${U}:F> · <t:${U}:R>\n⏱️ 30 min`);
    expect(embed.fields?.map((f) => [f.name, f.value])).toEqual([
      ['Yes', '3'],
      ['No', '0'],
      ['Maybe', '1'],
    ]);
    expect(embed.footer?.text).toBe(s.announcementFooter(7));
    expect(customIdsOf(payload)).toEqual([
      'events:rsvp:v1:12:0',
      'events:rsvp:v1:12:1',
      'events:rsvp:v1:12:2',
      'events:attendance:v1:12',
    ]);
    expect(payload.allowedMentions).toEqual({ parse: [] });
  });

  it('keeps only Attendance after the end, and no buttons when cancelled or without answers', () => {
    const ended = announcement(announcementView(event(), occurrence({ status: 'done' }), new Map()));
    expect(embedOf(ended).title).toBe(s.endedTitle('🐻 Bear Trap 1'));
    expect(customIdsOf(ended)).toEqual(['events:attendance:v1:12']);
    const cancelled = announcement(announcementView(event(), occurrence({ status: 'skipped' }), new Map()));
    expect(embedOf(cancelled).title).toBe(s.cancelledTitle('🐻 Bear Trap 1'));
    expect(customIdsOf(cancelled)).toEqual([]);
    const silent = announcement(announcementView(event({ rsvpOptions: [] }), occurrence(), new Map()));
    expect(embedOf(silent).fields ?? []).toEqual([]);
    expect(customIdsOf(silent)).toEqual([]);
  });

  it('escapes markdown in the names typed by users', () => {
    const payload = announcement(announcementView(event({ name: '**Raid**' }), occurrence(), new Map()));
    expect(embedOf(payload).title).toBe('🐻 \\*\\*Raid\\*\\*');
  });
});

describe('reminder', () => {
  it('pings only the roles it is given', () => {
    const link = 'https://discord.com/channels/g/c/m';
    const soon = reminder(event(), START, 10, ['role-1'], link);
    expect(soon.content).toBe(`${s.reminderSoon('🐻 Bear Trap 1', U)}\n${s.reminderLink(link)}\n<@&role-1>`);
    expect(soon.allowedMentions).toEqual({ roles: ['role-1'] });
    const now = reminder(event(), START, 0, [], null);
    expect(now.content).toBe(s.reminderNow('🐻 Bear Trap 1'));
    expect(now.allowedMentions).toEqual({ roles: [] });
  });
});

describe('management views', () => {
  it('shows an event card with its actions', () => {
    const payload = eventCard({
      event: event(),
      next: occurrence({ status: 'scheduled', id: 41 }),
      allianceTag: 'ELM',
    });
    const embed = embedOf(payload);
    expect(embed.fields?.map((f) => f.name)).toEqual([
      'Channel',
      'Repeats',
      'Next',
      'Reminders',
      'Mention',
      'Status',
    ]);
    expect(embed.fields?.[1]?.value).toBe('Every 2 days');
    expect(embed.fields?.[2]?.value).toBe(`<t:${U}:F>`);
    expect(embed.footer?.text).toBe(s.cardFooter(7, 'ELM'));
    expect(customIdsOf(payload)).toEqual([
      'events:edit:v1:7',
      'events:pause:v1:7',
      'events:skip:v1:7:41',
      'events:delete:v1:7',
    ]);
    // Without an upcoming occurrence (one in progress) Skip next keeps the event-only id.
    const running = eventCard({ event: event(), next: null, allianceTag: 'ELM' });
    expect(customIdsOf(running)).toContain('events:skip:v1:7');
    const paused = eventCard(
      { event: event({ status: 'paused' }), next: null, allianceTag: 'ELM' },
      'notice',
    );
    expect(customIdsOf(paused)).toContain('events:resume:v1:7');
    expect(paused.content).toBe('notice');
  });

  it('lists the events with a menu to pick one', () => {
    const summaries = Array.from({ length: LIST_MAX + 2 }, (_, i) => ({
      event: event({ id: i + 1 }),
      next: null,
      allianceTag: null,
    }));
    const payload = eventList(summaries);
    const description = embedOf(payload).description ?? '';
    expect(description.split('\n')).toHaveLength(LIST_MAX + 1);
    expect(description).toContain(s.listMore(2));
    expect(customIdsOf(payload)).toEqual(['events:pick:v1']);
    expect(eventList([]).content).toBe(s.listEmpty);
  });

  it('groups the attendance by answer and names the CSV after the event and the day', () => {
    const entries = [
      { ...person('a'), displayName: 'A', option: 'Yes', answeredAt: START },
      { ...person('b'), displayName: 'B', option: 'Yes', answeredAt: START },
      { ...person('c'), displayName: 'C', option: 'Maybe', answeredAt: START },
    ];
    const attendance = { event: event(), occurrence: occurrence(), entries };
    expect(
      attendanceEmbed(attendance)
        .toJSON()
        .fields?.map((f) => [f.name, f.value]),
    ).toEqual([
      ['Yes (2)', '<@a>, <@b>'],
      ['No (0)', '—'],
      ['Maybe (1)', '<@c>'],
    ]);
    expect(attendanceFileName(attendance)).toBe('attendance-7-20261201.csv');
    expect(attendanceEmbed({ ...attendance, entries: [] }).toJSON().description).toContain(s.attendanceEmpty);
  });

  it('names a person without Discord in bold instead of mentioning them', () => {
    const entries = [
      { ...person('a'), displayName: 'A', option: 'Yes', answeredAt: START },
      {
        identityId: testIdentity('portal:web-1'),
        discordUserId: null,
        displayName: 'Portal Nick',
        option: 'Yes',
        answeredAt: START,
      },
    ];
    const field = attendanceEmbed({ event: event(), occurrence: occurrence(), entries }).toJSON().fields?.[0];
    expect(field?.value).toBe('<@a>, **Portal Nick**');
  });

  it('escapes the markdown of the nickname of a person without Discord, a masked link too', () => {
    const entries = [
      {
        identityId: testIdentity('portal:web-2'),
        discordUserId: null,
        displayName: 'Ni*ck_ [x](https://e.x)',
        option: 'Yes',
        answeredAt: START,
      },
    ];
    const field = attendanceEmbed({ event: event(), occurrence: occurrence(), entries }).toJSON().fields?.[0];
    expect(field?.value).toBe('**Ni\\*ck\\_ \\[x](https://e.x)**');
  });

  it('cuts a long attendance list to fit an embed field', () => {
    const entries = Array.from({ length: 80 }, (_, i) => ({
      ...person(`12345678901234567${String(i).padStart(2, '0')}`),
      displayName: 'x',
      option: 'Yes',
      answeredAt: START,
    }));
    const field = attendanceEmbed({ event: event(), occurrence: occurrence(), entries }).toJSON().fields?.[0];
    expect(field?.value.length).toBeLessThanOrEqual(1024);
    expect(field?.value).toMatch(/…and \d+ more/);
  });
});
