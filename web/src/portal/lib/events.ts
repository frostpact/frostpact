import type { PortalEvent, PortalRecurrence } from '@api/portal';
import type { PortalLanguage, Translate } from '@portal/i18n';
import { ApiError } from '@shared/api/client';

const MINUTE_MS = 60_000;

export type Countdown = { kind: 'soon'; minutes: number } | { kind: 'live' } | { kind: 'ended' };

/** Where an occurrence is for the person: minutes to the start, on now, or over (answers open until the closing). */
export function countdown(startsAt: string, durationMinutes: number, now: Date): Countdown {
  const start = new Date(startsAt).getTime();
  const t = now.getTime();
  if (t < start) return { kind: 'soon', minutes: Math.ceil((start - t) / MINUTE_MS) };
  return t < start + durationMinutes * MINUTE_MS ? { kind: 'live' } : { kind: 'ended' };
}

export function countdownText(c: Countdown, lang: PortalLanguage, t: Translate): string {
  if (c.kind === 'live') return t('events.live');
  if (c.kind === 'ended') return t('events.ended');
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'always' });
  if (c.minutes < 60) return rtf.format(c.minutes, 'minute');
  // Whole hours, rounded down: 90 minutes are "in 1 hour", so the event is never sooner than the text says.
  if (c.minutes < 48 * 60) return rtf.format(Math.floor(c.minutes / 60), 'hour');
  return rtf.format(Math.round(c.minutes / 1440), 'day');
}

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** The week days of a weekly event where the phone is: the bot keeps those of UTC. */
export function localWeekdays(startsAt: string, utcWeekdays: readonly number[], timeZone?: string): number[] {
  const at = new Date(startsAt);
  const named = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone }).format(at);
  const local = WEEKDAY[named] ?? at.getUTCDay();
  const shift = (local - at.getUTCDay() + 7) % 7;
  return [...new Set(utcWeekdays.map((d) => (d + shift) % 7))].sort((a, b) => a - b);
}

/** The short name of a week day in the language: 29 Nov 2026 is a Sunday. */
export function weekdayName(day: number, lang: PortalLanguage): string {
  return new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2026, 10, 29 + day)),
  );
}

export function recurrenceText(
  r: PortalRecurrence,
  startsAt: string,
  lang: PortalLanguage,
  t: Translate,
  timeZone?: string,
): string {
  switch (r.kind) {
    case 'once':
      return t('events.once');
    case 'every_n_days':
      return r.intervalDays === 1 ? t('events.daily') : t('events.everyDays', { count: r.intervalDays });
    case 'weekly':
      return t('events.weekly', {
        // The list of the language: "Tue, Thu" in English, "周二、周四" in Chinese.
        days: new Intl.ListFormat(lang, { type: 'conjunction', style: 'narrow' }).format(
          localWeekdays(startsAt, r.weekdays, timeZone).map((d) => weekdayName(d, lang)),
        ),
      });
  }
}

export function durationText(minutes: number, lang: PortalLanguage): string {
  const unit = (n: number, u: 'hour' | 'minute') =>
    new Intl.NumberFormat(lang, { style: 'unit', unit: u, unitDisplay: 'short' }).format(n);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return unit(m, 'minute');
  return m === 0 ? unit(h, 'hour') : `${unit(h, 'hour')} ${unit(m, 'minute')}`;
}

export function replaceEvent(
  list: readonly PortalEvent[] | undefined,
  occurrenceId: string,
  next: PortalEvent | null,
): PortalEvent[] | undefined {
  if (!list) return undefined;
  return next === null
    ? list.filter((e) => e.occurrenceId !== occurrenceId)
    : list.map((e) => (e.occurrenceId === occurrenceId ? next : e));
}

/**
 * Whether pressing an option changes the answer: the one already chosen sends nothing (a PUT would redraw the
 * announcement on Discord and count among the 60 changes a minute).
 */
export function answerChanges(e: PortalEvent, option: number): boolean {
  const chosen = e.options[option];
  return chosen !== undefined && chosen !== e.mine;
}

/** An answer shown at once: the count moves from the old option to the new one (the server confirms or corrects). */
export function withAnswer(e: PortalEvent, option: number): PortalEvent {
  const chosen = e.options[option];
  if (chosen === undefined || chosen === e.mine) return e;
  const counts = e.options.map(
    (o, i) => (e.counts[i] ?? 0) + (o === chosen ? 1 : 0) - (o === e.mine ? 1 : 0),
  );
  return { ...e, mine: chosen, counts };
}

/** The occurrence of `?o=` (the url of an event push): digits only, else none. */
export function focusedOccurrence(search: string): string | null {
  const o = new URLSearchParams(search).get('o');
  return o !== null && /^\d{1,9}$/.test(o) ? o : null;
}

/** The occurrence of a chat card when it is in the list of the person, else none: no buttons. */
export function eventFor(
  list: readonly PortalEvent[] | undefined,
  occurrenceId: string | null,
): PortalEvent | null {
  if (occurrenceId === null || !list) return null;
  return list.find((e) => e.occurrenceId === occurrenceId) ?? null;
}

/**
 * The next moment the list changes by itself: an announcement goes out (`answersFrom`) or an event starts. The page
 * reads the events route again just after it, because no stream event tells it (the job that posts runs on the server).
 */
export function nextBoundary(list: readonly PortalEvent[] | undefined, now: Date): number | null {
  let next: number | null = null;
  for (const e of list ?? []) {
    for (const at of [e.answersFrom, e.startsAt]) {
      if (at === null) continue;
      const ms = new Date(at).getTime();
      if (ms > now.getTime() && (next === null || ms < next)) next = ms;
    }
  }
  return next;
}

/** The job that posts an announcement runs every 15 seconds: read again this long after a countdown reaches the hour. */
export const BOUNDARY_GRACE_MS = 20_000;
/** The longest delay of setTimeout (2^31-1 ms, about 24.8 days): a longer one fires at once. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * How long after `nowMs` to read the events route again for a boundary of nextBoundary; null for none, or when the wait is longer
 * than a timer can hold (the interval of the query reads again meanwhile).
 */
export function boundaryDelay(boundary: number | null, nowMs: number): number | null {
  if (boundary === null) return null;
  const wait = Math.max(boundary - nowMs, 0) + BOUNDARY_GRACE_MS;
  return wait > MAX_TIMER_MS ? null : wait;
}

/**
 * An answer that found its occurrence closed (`events.closed`) or gone (404: out of the list, or the module turned off):
 * the Events page says it at the top.
 */
export function answerGone(err: unknown): boolean {
  return err instanceof ApiError && (err.key === 'events.closed' || err.status === 404);
}
