import { UserFacingError } from '../../core/errors.ts';
import { DAY_MS } from '../structure/duration.ts';
import { eventsStrings as s } from './strings.ts';
import type { PresetRecurrence, Recurrence } from './types.ts';

/** Three-letter English names; the index is Date.getUTCDay(). */
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const FULL_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export const MAX_INTERVAL_DAYS = 365;
const MAX_AHEAD_MS = 365 * DAY_MS;

export interface Schedule {
  recurrence: Recurrence;
  anchorAt: Date;
}

/** The first start strictly after `after`, never before the anchor; null when the series has no more. */
export function nextStart(schedule: Schedule, after: Date): Date | null {
  const anchor = schedule.anchorAt.getTime();
  const t = after.getTime();
  const r = schedule.recurrence;
  switch (r.kind) {
    case 'once':
      return anchor > t ? new Date(anchor) : null;
    case 'every_n_days': {
      if (anchor > t) return new Date(anchor);
      const period = r.intervalDays * DAY_MS;
      return new Date(anchor + (Math.floor((t - anchor) / period) + 1) * period);
    }
    case 'weekly': {
      const timeOfDay = anchor % DAY_MS;
      const firstDay = Math.floor(Math.max(t, anchor - 1) / DAY_MS) * DAY_MS;
      for (let k = 0; k <= 7; k++) {
        const candidate = firstDay + k * DAY_MS + timeOfDay;
        if (candidate > t && candidate >= anchor && r.weekdays.includes(new Date(candidate).getUTCDay())) {
          return new Date(candidate);
        }
      }
      return null;
    }
  }
}

/** A UTC date (YYYY-MM-DD) and time (HH:MM) typed in a form; the start must be within the coming year. */
export function parseStart(date: string, time: string, now: Date): Date {
  const d = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/.exec(date);
  if (!d) throw new UserFacingError(s.invalidDate);
  const tm = /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(time);
  if (!tm) throw new UserFacingError(s.invalidTime);
  const year = Number(d[1]);
  const month = Number(d[2]);
  const day = Number(d[3]);
  const hours = Number(tm[1]);
  const minutes = Number(tm[2]);
  if (hours > 23 || minutes > 59) throw new UserFacingError(s.invalidTime);
  const start = new Date(Date.UTC(year, month - 1, day, hours, minutes));
  if (start.getUTCFullYear() !== year || start.getUTCMonth() !== month - 1 || start.getUTCDate() !== day) {
    throw new UserFacingError(s.invalidDate);
  }
  if (start.getTime() <= now.getTime()) throw new UserFacingError(s.startInPast);
  if (start.getTime() > now.getTime() + MAX_AHEAD_MS) throw new UserFacingError(s.startTooFar);
  return start;
}

/**
 * A schedule given as data (the panel): a future start within a year and a recurrence with the
 * rules of parseRecurrence; a weekly one with its days sorted, that starts on one of them.
 */
export function checkSchedule(startsAt: Date, recurrence: Recurrence, now: Date): Recurrence {
  if (!(startsAt.getTime() > now.getTime())) throw new UserFacingError(s.startInPast);
  if (startsAt.getTime() > now.getTime() + MAX_AHEAD_MS) throw new UserFacingError(s.startTooFar);
  switch (recurrence.kind) {
    case 'once':
      return { kind: 'once' };
    case 'every_n_days': {
      const n = recurrence.intervalDays;
      if (!Number.isInteger(n) || n < 1 || n > MAX_INTERVAL_DAYS)
        throw new UserFacingError(s.invalidRecurrence);
      return { kind: 'every_n_days', intervalDays: n };
    }
    case 'weekly': {
      const days = [...new Set(recurrence.weekdays)].sort((a, b) => a - b);
      if (days.length === 0 || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
        throw new UserFacingError(s.invalidRecurrence);
      }
      const first = startsAt.getUTCDay();
      if (!days.includes(first)) {
        throw new UserFacingError(s.firstDayNotInWeekdays(dayName(first), formatWeekdays(days)));
      }
      return { kind: 'weekly', weekdays: days };
    }
  }
}

/** once · daily · every day · every N days · weekly · weekly tue,thu — read from the first start. */
export function parseRecurrence(input: string, first: Date): Recurrence {
  const text = input.trim().toLowerCase().replace(/\s+/g, ' ');
  if (text === 'once') return { kind: 'once' };
  if (text === 'daily' || text === 'every day') return { kind: 'every_n_days', intervalDays: 1 };
  const days = /^every (\d{1,3}) days?$/.exec(text);
  if (days) {
    const n = Number(days[1]);
    if (n < 1 || n > MAX_INTERVAL_DAYS) throw new UserFacingError(s.invalidRecurrence);
    return { kind: 'every_n_days', intervalDays: n };
  }
  const weekly = /^weekly(?: (.+))?$/.exec(text);
  if (!weekly) throw new UserFacingError(s.invalidRecurrence);
  const firstDay = first.getUTCDay();
  if (weekly[1] === undefined) return { kind: 'weekly', weekdays: [firstDay] };
  const weekdays = parseWeekdays(weekly[1]);
  if (!weekdays.includes(firstDay)) {
    throw new UserFacingError(s.firstDayNotInWeekdays(dayName(firstDay), formatWeekdays(weekdays)));
  }
  return { kind: 'weekly', weekdays };
}

/** "tue, thu" or "tuesday thursday" → [2, 4]; at least three letters per day. */
function parseWeekdays(list: string): number[] {
  const days = new Set<number>();
  for (const token of list.split(/[\s,]+/).filter((t) => t.length > 0)) {
    const index = token.length >= 3 ? FULL_NAMES.findIndex((name) => name.startsWith(token)) : -1;
    if (index < 0) throw new UserFacingError(s.invalidRecurrence);
    days.add(index);
  }
  if (days.size === 0) throw new UserFacingError(s.invalidRecurrence);
  return [...days].sort((a, b) => a - b);
}

export function dayName(day: number): string {
  const name = WEEKDAYS[day] ?? '?';
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function formatWeekdays(days: readonly number[]): string {
  return days.map(dayName).join(', ');
}

export function formatRecurrence(r: Recurrence): string {
  switch (r.kind) {
    case 'once':
      return s.recurrenceOnce;
    case 'every_n_days':
      return r.intervalDays === 1 ? s.recurrenceDaily : s.recurrenceDays(r.intervalDays);
    case 'weekly':
      return s.recurrenceWeekly(formatWeekdays(r.weekdays));
  }
}

export function formatReminders(offsets: readonly number[]): string {
  return offsets.length === 0 ? s.noReminders : s.reminders(offsets.join(', '));
}

/** The text that parseRecurrence reads back as `r`: it fills the Repeat field of the form. */
export function recurrenceInput(r: Recurrence | PresetRecurrence): string {
  switch (r.kind) {
    case 'once':
      return 'once';
    case 'every_n_days':
      return r.intervalDays === 1 ? 'daily' : `every ${r.intervalDays} days`;
    case 'weekly':
      return r.weekdays === null || r.weekdays.length === 0
        ? 'weekly'
        : `weekly ${r.weekdays.map((d) => WEEKDAYS[d]).join(',')}`;
  }
}

export function dateInput(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function timeInput(at: Date): string {
  return at.toISOString().slice(11, 16);
}
