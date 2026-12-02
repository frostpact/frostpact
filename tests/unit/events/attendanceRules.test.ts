import { describe, expect, it } from 'vitest';
import { occurrenceEnded } from '../../../src/modules/events/attendanceRules.ts';

const START = new Date('2026-12-01T18:00:00Z');
const MINUTE = 60_000;
const at = (min: number) => new Date(START.getTime() + min * MINUTE);
const event = { durationMinutes: 30 };

describe('occurrenceEnded', () => {
  it('is over once closed, or announced and past its end while the closing is still to come', () => {
    expect(occurrenceEnded(event, { startsAt: START, status: 'done' }, at(-60))).toBe(true);
    expect(occurrenceEnded(event, { startsAt: START, status: 'posted' }, at(29))).toBe(false);
    expect(occurrenceEnded(event, { startsAt: START, status: 'posted' }, at(30))).toBe(true);
    // Never announced (an outage), or cancelled: not an occurrence that took place.
    expect(occurrenceEnded(event, { startsAt: START, status: 'scheduled' }, at(120))).toBe(false);
    expect(occurrenceEnded(event, { startsAt: START, status: 'skipped' }, at(120))).toBe(false);
  });
});
