import { describe, expect, it } from 'vitest';
import type { AllianceEvent, Occurrence } from '@api/admin';
import { fmtDateTime } from '@shared/lib/format';
import {
  announcedAt,
  buildRecurrence,
  firstFutureStart,
  formFromEvent,
  postLabel,
  postLine,
  updateBody,
  validate,
  type EditorForm,
} from '@admin/pages/events/EventEditorModel';

/** Bear Trap 1 of ELM, every 2 days at 18:00 UTC from Tuesday 1 Dec. */
const event = (over: Partial<AllianceEvent> = {}): AllianceEvent => ({
  id: '7',
  allianceId: '1',
  presetKey: 'bear-trap-1',
  name: 'Bear Trap 1',
  emoji: '🐻',
  recurrence: { kind: 'every_n_days', days: 2 },
  anchorAt: '2026-12-01T18:00:00.000Z',
  durationMinutes: 30,
  reminderOffsets: [30, 10, 0],
  postAheadHours: 24,
  mentionRole: true,
  rsvpOptions: ['Yes', 'No', 'Maybe'],
  channelName: 'elm-events',
  status: 'active',
  createdBy: { id: '2', name: 'Dax' },
  createdAt: '2026-11-20T10:00:00.000Z',
  ...over,
});
const occurrence = (startsAt: string, status: Occurrence['status']): Occurrence => ({
  id: status === 'projected' ? null : '12',
  eventId: '7',
  startsAt,
  status,
  options: [],
});

describe('formFromEvent', () => {
  it('starts from the next occurrence, else from the first one, with every field of the event', () => {
    expect(formFromEvent(event(), '2026-12-03T18:00:00.000Z')).toEqual({
      presetId: '',
      presetKey: 'bear-trap-1',
      name: 'Bear Trap 1',
      emoji: '🐻',
      allianceId: '1',
      date: '2026-12-03',
      time: '18:00',
      repeatKind: 'every_n',
      everyN: '2',
      weekdays: [],
      duration: '30',
      reminders: [30, 10, 0],
      postAhead: '24',
      mentionRole: true,
      options: ['Yes', 'No', 'Maybe'],
    });
    expect(formFromEvent(event({ allianceId: null }), null)).toMatchObject({
      allianceId: '',
      date: '2026-12-01',
      time: '18:00',
    });
  });

  it('reads every repeat of the bot', () => {
    const repeat = (recurrence: AllianceEvent['recurrence']) => {
      const f = formFromEvent(event({ recurrence }), null);
      return [f.repeatKind, f.everyN, f.weekdays];
    };
    expect(repeat({ kind: 'once' })).toEqual(['once', '2', []]);
    expect(repeat({ kind: 'every_n_days', days: 1 })).toEqual(['daily', '2', []]);
    expect(repeat({ kind: 'every_n_days', days: 5 })).toEqual(['every_n', '5', []]);
    expect(repeat({ kind: 'weekly', weekdays: [2, 4] })).toEqual(['weekly', '2', [2, 4]]);
  });
});

describe('buildRecurrence', () => {
  const form = (over: Partial<EditorForm>) => ({ ...formFromEvent(event(), null), ...over });
  it('gives the recurrence of the API for each repeat, weekly days sorted', () => {
    expect(buildRecurrence(form({ repeatKind: 'once' }))).toEqual({ kind: 'once' });
    expect(buildRecurrence(form({ repeatKind: 'daily', everyN: '9' }))).toEqual({
      kind: 'every_n_days',
      days: 1,
    });
    expect(buildRecurrence(form({ repeatKind: 'every_n', everyN: '3' }))).toEqual({
      kind: 'every_n_days',
      days: 3,
    });
    expect(buildRecurrence(form({ repeatKind: 'weekly', weekdays: [4, 0, 2] }))).toEqual({
      kind: 'weekly',
      weekdays: [0, 2, 4],
    });
  });
});

describe('updateBody', () => {
  const original = formFromEvent(event(), '2026-12-03T18:00:00.000Z');

  it('keeps the calendar (schedule null) when date, time and repeats are the same', () => {
    const edited = {
      ...original,
      name: '  Bear Trap A ',
      reminders: [0, 30, 60],
      options: [' Going ', 'No'],
    };
    expect(updateBody(edited, original)).toEqual({
      name: 'Bear Trap A',
      emoji: '🐻',
      durationMinutes: 30,
      reminderOffsets: [60, 30, 0],
      postAheadHours: 24,
      mentionRole: true,
      rsvpOptions: ['Going', 'No'],
      schedule: null,
    });
  });

  it('moves the schedule when the date, the time or the repeats change', () => {
    expect(updateBody({ ...original, date: '2026-12-04' }, original).schedule).toEqual({
      startsAt: '2026-12-04T18:00:00.000Z',
      recurrence: { kind: 'every_n_days', days: 2 },
    });
    expect(updateBody({ ...original, time: '19:30' }, original).schedule?.startsAt).toBe(
      '2026-12-03T19:30:00.000Z',
    );
    expect(updateBody({ ...original, everyN: '3' }, original).schedule).toEqual({
      startsAt: '2026-12-03T18:00:00.000Z',
      recurrence: { kind: 'every_n_days', days: 3 },
    });
  });

  it('compares with the form as it was opened: a later next occurrence would move the calendar', () => {
    // The baseline must stay the one of the mount: rebuilt after a refetch it would flip `moved`.
    const later = formFromEvent(event(), '2026-12-05T18:00:00.000Z');
    expect(updateBody(original, later).schedule).not.toBeNull();
    expect(updateBody(original, original).schedule).toBeNull();
  });
});

describe('firstFutureStart', () => {
  const now = new Date('2026-12-01T18:10:00.000Z');
  it('proposes the first occurrence that has not started, as Edit schedule on Discord', () => {
    const upcoming = [
      occurrence('2026-12-01T18:00:00.000Z', 'posted'),
      occurrence('2026-12-03T18:00:00.000Z', 'scheduled'),
      occurrence('2026-12-05T18:00:00.000Z', 'projected'),
    ];
    expect(firstFutureStart(upcoming, now)).toBe('2026-12-03T18:00:00.000Z');
    expect(firstFutureStart(upcoming.slice(2), now)).toBe('2026-12-05T18:00:00.000Z');
  });

  it('gives null when nothing is ahead: the form starts from the first occurrence', () => {
    expect(firstFutureStart([occurrence('2026-12-01T18:00:00.000Z', 'posted')], now)).toBeNull();
    expect(firstFutureStart([], now)).toBeNull();
  });
});

describe('validate', () => {
  const valid = formFromEvent(event(), null);
  it("passes a filled form: the limits are the server's", () => {
    expect(validate(valid)).toEqual({});
    expect(validate({ ...valid, name: 'x'.repeat(80), duration: '5000' })).toEqual({});
  });

  it('names each field empty or unreadable', () => {
    expect(
      validate({
        ...valid,
        name: ' ',
        emoji: '',
        date: '2026-13-40',
        repeatKind: 'every_n',
        everyN: 'two',
        duration: '',
        postAhead: '1.5',
        options: ['Yes', ' '],
      }),
    ).toEqual({
      name: 'Give the event a name.',
      emoji: 'Pick an emoji.',
      date: 'Pick a date and a time.',
      everyN: 'Use a number of days.',
      duration: 'Use a number of minutes.',
      postAhead: 'Use a number of hours.',
      options: 'Write each answer, or remove it.',
    });
    expect(validate({ ...valid, repeatKind: 'weekly', weekdays: [] })).toEqual({
      weekdays: 'Pick at least one day.',
    });
    expect(validate({ ...valid, time: '' })).toEqual({ date: 'Pick a date and a time.' });
  });
});

describe('postLabel', () => {
  const now = new Date('2026-11-26T07:30:00.000Z');

  it('says now when the time to post is already past: the bot posts on save', () => {
    // 08:10 today with 24 h ahead: 08:10 yesterday.
    expect(postLabel(new Date('2026-11-25T08:10:00.000Z'), now)).toBe('now');
  });

  it('says when a later announcement goes out', () => {
    expect(postLabel(new Date('2026-11-26T18:30:00.000Z'), now)).toBe('in 11 h');
  });

  it('waits for a date and a time', () => {
    expect(postLabel(null, now)).toBe('when posted');
  });
});

describe('postLine', () => {
  const now = new Date('2026-11-26T07:30:00.000Z');
  const start = new Date('2026-11-26T18:00:00.000Z');
  const upcoming = [
    occurrence('2026-11-26T18:00:00.000Z', 'posted'),
    occurrence('2026-11-28T18:00:00.000Z', 'scheduled'),
  ];

  it('says that the announcement already posted for the date shown is updated on save', () => {
    // An edit of the event: its next occurrence was announced at 18:00 yesterday.
    const postAt = new Date('2026-11-25T18:00:00.000Z');
    expect(postLine(postAt, announcedAt(upcoming, start), now)).toBe(
      'The bot updates the announcement already posted as soon as you save.',
    );
  });

  it('says when the bot posts an announcement not posted yet', () => {
    const postAt = new Date('2026-11-27T18:00:00.000Z');
    expect(announcedAt(upcoming, new Date('2026-11-28T18:00:00.000Z'))).toBe(false);
    expect(postLine(postAt, false, now)).toBe(`The bot posts the announcement on ${fmtDateTime(postAt)}.`);
    expect(postLine(new Date('2026-11-25T08:10:00.000Z'), false, now)).toBe(
      'The bot posts the announcement as soon as you save.',
    );
    expect(postLine(null, false, now)).toBe('The bot posts the announcement as soon as you save.');
  });

  it('finds an announcement only at its own date, and none for a new event', () => {
    expect(announcedAt(upcoming, new Date('2026-11-26T18:30:00.000Z'))).toBe(false);
    expect(announcedAt([occurrence('2026-11-26T18:00:00.000Z', 'scheduled')], start)).toBe(false);
    expect(announcedAt([], start)).toBe(false);
    expect(announcedAt(upcoming, null)).toBe(false);
  });
});
