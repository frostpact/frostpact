import { describe, expect, it } from 'vitest';
import {
  checkSchedule,
  dateInput,
  formatRecurrence,
  formatReminders,
  nextStart,
  parseRecurrence,
  parseStart,
  recurrenceInput,
  timeInput,
} from '../../../src/modules/events/recurrence.ts';
import { eventsStrings as s } from '../../../src/modules/events/strings.ts';
import type { Recurrence } from '../../../src/modules/events/types.ts';

const at = (iso: string) => new Date(iso);
/** 2026-12-01 is a Tuesday. */
const TUESDAY = at('2026-12-01T18:00:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const later = (ms: number) => new Date(TUESDAY.getTime() + ms);

describe('nextStart', () => {
  it('repeats every N days from the anchor', () => {
    const recurrence: Recurrence = { kind: 'every_n_days', intervalDays: 2 };
    const schedule = { recurrence, anchorAt: TUESDAY };
    expect(nextStart(schedule, later(-HOUR))).toEqual(TUESDAY);
    expect(nextStart(schedule, TUESDAY)).toEqual(later(2 * DAY));
    expect(nextStart(schedule, later(DAY))).toEqual(later(2 * DAY));
    expect(nextStart(schedule, later(2 * DAY))).toEqual(later(4 * DAY));
  });

  it('has a single start for a one-off event', () => {
    const schedule = { recurrence: { kind: 'once' } as Recurrence, anchorAt: TUESDAY };
    expect(nextStart(schedule, at('2026-11-30T00:00:00Z'))).toEqual(TUESDAY);
    expect(nextStart(schedule, TUESDAY)).toBeNull();
  });

  it('repeats on the chosen weekdays at the time of the anchor', () => {
    const schedule = { recurrence: { kind: 'weekly', weekdays: [2, 4] } as Recurrence, anchorAt: TUESDAY };
    expect(nextStart(schedule, at('2026-11-30T00:00:00Z'))).toEqual(TUESDAY);
    expect(nextStart(schedule, TUESDAY)).toEqual(at('2026-12-03T18:00:00Z'));
    expect(nextStart(schedule, at('2026-12-03T19:00:00Z'))).toEqual(at('2026-12-08T18:00:00Z'));
  });

  it('never goes back before the anchor', () => {
    const thursday = at('2026-12-03T18:00:00Z');
    const schedule = { recurrence: { kind: 'weekly', weekdays: [2, 4] } as Recurrence, anchorAt: thursday };
    expect(nextStart(schedule, at('2026-11-30T00:00:00Z'))).toEqual(thursday);
  });
});

describe('parseRecurrence', () => {
  it.each<[string, Recurrence]>([
    ['once', { kind: 'once' }],
    ['Daily', { kind: 'every_n_days', intervalDays: 1 }],
    ['every day', { kind: 'every_n_days', intervalDays: 1 }],
    ['every 3 days', { kind: 'every_n_days', intervalDays: 3 }],
    ['  EVERY   14 DAYS ', { kind: 'every_n_days', intervalDays: 14 }],
    ['weekly', { kind: 'weekly', weekdays: [2] }],
    ['weekly tue, thu', { kind: 'weekly', weekdays: [2, 4] }],
    ['weekly thursday tuesday', { kind: 'weekly', weekdays: [2, 4] }],
  ])('reads %j', (input, expected) => {
    expect(parseRecurrence(input, TUESDAY)).toEqual(expected);
  });

  it.each(['every 0 days', 'every 400 days', 'sometimes', 'weekly xyz', 'weekly tu', ''])(
    'rejects %j',
    (input) => {
      expect(() => parseRecurrence(input, TUESDAY)).toThrow(s.invalidRecurrence);
    },
  );

  it('needs the first date on one of the weekdays', () => {
    expect(() => parseRecurrence('weekly mon,wed', TUESDAY)).toThrow(
      s.firstDayNotInWeekdays('Tue', 'Mon, Wed'),
    );
  });
});

describe('formatting', () => {
  it('describes recurrences and reminders in English', () => {
    expect(formatRecurrence({ kind: 'once' })).toBe('Only once');
    expect(formatRecurrence({ kind: 'every_n_days', intervalDays: 1 })).toBe('Every day');
    expect(formatRecurrence({ kind: 'every_n_days', intervalDays: 2 })).toBe('Every 2 days');
    expect(formatRecurrence({ kind: 'weekly', weekdays: [2, 4] })).toBe('Every week on Tue, Thu');
    expect(formatReminders([30, 10, 0])).toBe('30, 10, 0 min before');
    expect(formatReminders([])).toBe('No reminders');
  });

  it.each<Recurrence>([
    { kind: 'once' },
    { kind: 'every_n_days', intervalDays: 1 },
    { kind: 'every_n_days', intervalDays: 28 },
    { kind: 'weekly', weekdays: [2, 4] },
  ])('writes %j back as form text', (r) => {
    expect(parseRecurrence(recurrenceInput(r), TUESDAY)).toEqual(r);
  });

  it('leaves the days of a catalog weekly recurrence to the first date', () => {
    expect(recurrenceInput({ kind: 'weekly', weekdays: null })).toBe('weekly');
  });
});

describe('parseStart', () => {
  const now = at('2026-11-15T10:00:00Z');

  it('reads a UTC date and time', () => {
    expect(parseStart('2026-12-01', '18:00', now)).toEqual(TUESDAY);
    expect(parseStart(' 2026-12-1 ', '18.00', now)).toEqual(TUESDAY);
    expect(dateInput(TUESDAY)).toBe('2026-12-01');
    expect(timeInput(TUESDAY)).toBe('18:00');
  });

  it('rejects impossible or badly written values', () => {
    expect(() => parseStart('2026-02-30', '18:00', now)).toThrow(s.invalidDate);
    expect(() => parseStart('01/12/2026', '18:00', now)).toThrow(s.invalidDate);
    expect(() => parseStart('2026-12-01', '24:00', now)).toThrow(s.invalidTime);
    expect(() => parseStart('2026-12-01', '6pm', now)).toThrow(s.invalidTime);
  });

  it('wants a start within the coming year', () => {
    expect(() => parseStart('2026-11-15', '09:00', now)).toThrow(s.startInPast);
    expect(() => parseStart('2028-01-01', '00:00', now)).toThrow(s.startTooFar);
  });
});

describe('checkSchedule', () => {
  const now = later(-DAY);

  it('keeps a valid schedule, with the days of a weekly one sorted and once each', () => {
    expect(checkSchedule(TUESDAY, { kind: 'once' }, now)).toEqual({ kind: 'once' });
    expect(checkSchedule(TUESDAY, { kind: 'every_n_days', intervalDays: 365 }, now)).toEqual({
      kind: 'every_n_days',
      intervalDays: 365,
    });
    expect(checkSchedule(TUESDAY, { kind: 'weekly', weekdays: [4, 2, 4] }, now)).toEqual({
      kind: 'weekly',
      weekdays: [2, 4],
    });
  });

  it('refuses a start that passed or is more than a year away', () => {
    expect(() => checkSchedule(TUESDAY, { kind: 'once' }, TUESDAY)).toThrow(s.startInPast);
    expect(() => checkSchedule(later(366 * DAY), { kind: 'once' }, later(-HOUR))).toThrow(s.startTooFar);
  });

  it('refuses a recurrence the form would refuse', () => {
    for (const intervalDays of [0, 366, 1.5]) {
      expect(() => checkSchedule(TUESDAY, { kind: 'every_n_days', intervalDays }, now)).toThrow(
        s.invalidRecurrence,
      );
    }
    for (const weekdays of [[], [7], [-1], [2.5]]) {
      expect(() => checkSchedule(TUESDAY, { kind: 'weekly', weekdays }, now)).toThrow(s.invalidRecurrence);
    }
    expect(() => checkSchedule(TUESDAY, { kind: 'weekly', weekdays: [1, 3] }, now)).toThrow(
      s.firstDayNotInWeekdays('Tue', 'Mon, Wed'),
    );
  });
});
