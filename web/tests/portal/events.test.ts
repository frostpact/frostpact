import { describe, expect, it } from 'vitest';
import type { PortalEvent } from '@api/portal';
import { translate } from '@portal/i18n';
import { ApiError } from '@shared/api/client';
import {
  answerChanges,
  answerGone,
  boundaryDelay,
  countdown,
  countdownText,
  durationText,
  localWeekdays,
  nextBoundary,
  recurrenceText,
  eventFor,
  focusedOccurrence,
  replaceEvent,
  withAnswer,
} from '@portal/lib/events';
import { loadEveryCatalog } from './catalogs';

loadEveryCatalog();

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params);
const ev = (over: Partial<PortalEvent> = {}): PortalEvent => ({
  occurrenceId: '7',
  eventId: '3',
  name: 'Bear Trap',
  emoji: '🐻',
  allianceTag: 'ELM',
  startsAt: '2026-11-24T18:00:00.000Z',
  durationMinutes: 30,
  recurrence: { kind: 'weekly', weekdays: [2] },
  status: 'posted',
  answersFrom: null,
  options: ['Yes', 'No', 'Maybe'],
  counts: [2, 1, 0],
  mine: 'No',
  ...over,
});

describe('the events of the portal', () => {
  it('counts down to the start, then says it is on, then over', () => {
    const at = (iso: string) => countdown('2026-11-24T18:00:00.000Z', 30, new Date(iso));
    expect(at('2026-11-24T17:50:00Z')).toEqual({ kind: 'soon', minutes: 10 });
    expect(at('2026-11-24T17:59:30Z')).toEqual({ kind: 'soon', minutes: 1 });
    expect(at('2026-11-24T18:00:00Z')).toEqual({ kind: 'live' });
    expect(at('2026-11-24T18:30:00Z')).toEqual({ kind: 'ended' });
  });

  it('writes the countdown with Intl in the language of the person', () => {
    expect(countdownText({ kind: 'soon', minutes: 5 }, 'en', t)).toBe('in 5 minutes');
    expect(countdownText({ kind: 'soon', minutes: 180 }, 'en', t)).toBe('in 3 hours');
    expect(countdownText({ kind: 'soon', minutes: 3 * 1440 }, 'en', t)).toBe('in 3 days');
    expect(countdownText({ kind: 'soon', minutes: 5 }, 'ru', t)).toContain('5 минут');
  });

  it('moves the week days of UTC to the zone of the phone', () => {
    // Monday 23:00 UTC is Tuesday in Moscow and still Monday in New York.
    expect(localWeekdays('2026-11-23T23:00:00.000Z', [1], 'Europe/Moscow')).toEqual([2]);
    expect(localWeekdays('2026-11-23T23:00:00.000Z', [1], 'America/New_York')).toEqual([1]);
    // Tuesday 02:00 UTC is Monday in New York; Saturday + Sunday wrap around.
    expect(localWeekdays('2026-11-24T02:00:00.000Z', [2, 0], 'America/New_York')).toEqual([1, 6]);
    expect(localWeekdays('2026-11-24T18:00:00.000Z', [2, 4], 'UTC')).toEqual([2, 4]);
  });

  it('writes the recurrence and the duration', () => {
    expect(recurrenceText({ kind: 'once' }, ev().startsAt, 'en', t, 'UTC')).toBe(t('events.once'));
    expect(recurrenceText({ kind: 'every_n_days', intervalDays: 1 }, ev().startsAt, 'en', t, 'UTC')).toBe(
      t('events.daily'),
    );
    expect(recurrenceText({ kind: 'every_n_days', intervalDays: 2 }, ev().startsAt, 'en', t, 'UTC')).toBe(
      'Every 2 days',
    );
    expect(recurrenceText({ kind: 'weekly', weekdays: [2, 4] }, ev().startsAt, 'en', t, 'UTC')).toBe(
      'Weekly: Tue, Thu',
    );
    expect(durationText(30, 'en')).toBe('30 min');
    expect(durationText(60, 'en')).toBe('1 hr');
    expect(durationText(90, 'en')).toBe('1 hr 30 min');
  });

  it('moves the counts with an answer and replaces the occurrence after the server answers', () => {
    expect(withAnswer(ev(), 0)).toMatchObject({ mine: 'Yes', counts: [3, 0, 0] });
    expect(withAnswer(ev({ mine: null }), 2)).toMatchObject({ mine: 'Maybe', counts: [2, 1, 1] });
    expect(withAnswer(ev(), 1)).toEqual(ev());
    expect(withAnswer(ev(), 9)).toEqual(ev());
    const list = [ev(), ev({ occurrenceId: '8' })];
    expect(replaceEvent(list, '7', ev({ mine: 'Yes' }))?.[0]?.mine).toBe('Yes');
    expect(replaceEvent(list, '7', null)?.map((e) => e.occurrenceId)).toEqual(['8']);
    expect(replaceEvent(undefined, '7', null)).toBeUndefined();
  });

  it('reads the occurrence a push opened', () => {
    expect(focusedOccurrence('?o=42')).toBe('42');
    expect(focusedOccurrence('?o=4x')).toBeNull();
    expect(focusedOccurrence('')).toBeNull();
  });

  it('gives the answer buttons of a chat card only for an occurrence of the list', () => {
    const list = [ev(), ev({ occurrenceId: '8' })];
    expect(eventFor(list, '8')?.occurrenceId).toBe('8');
    expect(eventFor(list, '99')).toBeNull();
    expect(eventFor(list, null)).toBeNull();
    expect(eventFor(undefined, '7')).toBeNull();
    expect(eventFor([], '7')).toBeNull();
  });

  it('finds the next hour the list changes by itself', () => {
    const now = new Date('2026-11-24T10:00:00Z');
    const list = [
      ev({ startsAt: '2026-11-24T18:00:00.000Z' }),
      ev({
        occurrenceId: '8',
        status: 'scheduled',
        answersFrom: '2026-11-24T12:00:00.000Z',
        startsAt: '2026-11-25T18:00:00.000Z',
      }),
    ];
    expect(nextBoundary(list, now)).toBe(new Date('2026-11-24T12:00:00Z').getTime());
    expect(nextBoundary([ev({ startsAt: '2026-11-24T09:00:00.000Z' })], now)).toBeNull();
    expect(nextBoundary(undefined, now)).toBeNull();
  });

  it('reads again 20 s after the hour, when the job (every 15 s) has run, and never arms a timer that fires at once', () => {
    const now = new Date('2026-11-24T10:00:00Z').getTime();
    expect(boundaryDelay(null, now)).toBeNull();
    expect(boundaryDelay(now + 60_000, now)).toBe(80_000);
    // A boundary just passed (the page was asleep): 20 s from now.
    expect(boundaryDelay(now - 5_000, now)).toBe(20_000);
    // setTimeout fires at once past 2^31-1 ms (about 24.8 days): no timer, the interval of the query reads again.
    expect(boundaryDelay(now + 2 ** 31 - 1 - 20_000, now)).toBe(2 ** 31 - 1);
    expect(boundaryDelay(now + 30 * 86_400_000, now)).toBeNull();
  });

  it('sends an answer only when it changes: the option already chosen sends nothing (no redraw on Discord)', () => {
    expect(answerChanges(ev(), 1)).toBe(false);
    expect(answerChanges(ev(), 0)).toBe(true);
    expect(answerChanges(ev({ mine: null }), 1)).toBe(true);
    expect(answerChanges(ev(), 9)).toBe(false);
  });

  it('rounds the hours down: 90 minutes are "in 1 hour", never "in 2 hours"', () => {
    const soon = (minutes: number) => countdownText({ kind: 'soon', minutes }, 'en', t);
    expect(soon(60)).toBe('in 1 hour');
    expect(soon(90)).toBe('in 1 hour');
    expect(soon(119)).toBe('in 1 hour');
    expect(soon(120)).toBe('in 2 hours');
    expect(soon(48 * 60 - 1)).toBe('in 47 hours');
  });

  it('joins the week days as the language does: commas in English, 、 in Chinese', () => {
    const zh = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
      translate('zh-CN', key, params);
    expect(recurrenceText({ kind: 'weekly', weekdays: [2, 4] }, ev().startsAt, 'zh-CN', zh, 'UTC')).toBe(
      '每周：周二、周四',
    );
    expect(recurrenceText({ kind: 'weekly', weekdays: [2, 4, 6] }, ev().startsAt, 'en', t, 'UTC')).toBe(
      'Weekly: Tue, Thu, Sat',
    );
  });

  it('knows an answer that found its event closed or gone', () => {
    expect(answerGone(new ApiError(422, 'rejected', 'x', { key: 'events.closed' }))).toBe(true);
    expect(answerGone(new ApiError(404, 'not_found', 'x'))).toBe(true);
    expect(answerGone(new ApiError(422, 'rejected', 'x', { key: 'events.unknownOption' }))).toBe(false);
    expect(answerGone(new ApiError(429, 'rate_limited', 'x'))).toBe(false);
    expect(answerGone(new Error('x'))).toBe(false);
  });
});
