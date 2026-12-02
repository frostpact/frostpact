import { describe, expect, it } from 'vitest';
import {
  attendanceRate,
  cellState,
  indexAttendance,
  lastStates,
  occurrencesFor,
  optionState,
  wasMemberAt,
  type AttMember,
  type AttOccurrence,
} from '../../../src/modules/admin/attendance.ts';
import { testIdentity } from '../../helpers/people.ts';

const day = (d: number) => new Date(Date.UTC(2026, 10, d, 19, 30));
const M1 = testIdentity('m1');
const member: AttMember = { id: M1, allianceId: 1, status: 'approved', approvedAt: day(5) };
const occ = (id: number, d: number, over: Partial<AttOccurrence> = {}): AttOccurrence => ({
  id,
  eventId: 10,
  allianceId: 1,
  startsAt: day(d),
  status: 'done',
  ...over,
});

describe('optionState', () => {
  it.each([
    ['Going', 'going'],
    ['Yes, I will be there', 'going'],
    ['No', 'notgoing'],
    ['Not going', 'notgoing'],
    ['Unavailable', 'notgoing'],
    ['Maybe', 'maybe'],
    ['maybe later', 'maybe'],
  ] as const)('%s → %s', (option, state) => {
    expect(optionState(option)).toBe(state);
  });
});

describe('cellState and wasMemberAt', () => {
  it('counts a member only from the approval on, also after leaving', () => {
    expect(wasMemberAt(member, day(4))).toBe(false);
    expect(wasMemberAt(member, day(5))).toBe(true);
    expect(wasMemberAt({ ...member, status: 'left' }, day(9))).toBe(true);
    expect(wasMemberAt({ ...member, status: 'pending' }, day(9))).toBe(false);
    expect(wasMemberAt({ ...member, approvedAt: null }, day(9))).toBe(false);
  });

  it('uses the mark of an ended occurrence, else the answer, else no answer', () => {
    const idx = indexAttendance(
      [
        { occurrenceId: 1, identityId: M1, option: 'Going' },
        { occurrenceId: 2, identityId: M1, option: 'Going' },
        { occurrenceId: 3, identityId: M1, option: 'Maybe' },
      ],
      [{ occurrenceId: 1, identityId: M1, present: false }],
    );
    expect(cellState(member, occ(1, 6), idx)).toBe('absent');
    expect(cellState(member, occ(2, 7), idx)).toBe('going');
    expect(cellState(member, occ(3, 30, { status: 'scheduled' }), idx)).toBe('maybe');
    expect(cellState(member, occ(4, 8), idx)).toBe('noanswer');
    expect(cellState(member, occ(5, 2), idx)).toBe('notmember');
  });
});

describe('occurrencesFor, lastStates, attendanceRate', () => {
  const occurrences = [
    occ(1, 10),
    occ(2, 3),
    occ(3, 12, { allianceId: null }),
    occ(4, 14, { allianceId: 2 }),
    occ(5, 16, { status: 'skipped' }),
    ...Array.from({ length: 9 }, (_, i) => occ(20 + i, 17 + i)),
  ];
  const idx = indexAttendance([
    { occurrenceId: 1, identityId: M1, option: 'Going' },
    { occurrenceId: 3, identityId: M1, option: 'Not going' },
  ]);

  it('keeps the own alliance and the state events, without the skipped ones, by start', () => {
    expect(
      occurrencesFor(member, occurrences)
        .map((o) => o.id)
        .slice(0, 3),
    ).toEqual([2, 1, 3]);
    expect(occurrencesFor(member, occurrences).some((o) => o.id === 4 || o.id === 5)).toBe(false);
  });

  it('gives the last 8 ended occurrences, oldest first', () => {
    const last = lastStates(member, occurrences, idx);
    expect(last).toHaveLength(8);
    expect(last.map((l) => l.occurrence.id)).toEqual([21, 22, 23, 24, 25, 26, 27, 28]);
  });

  it('rates attended over eligible, from a date on', () => {
    expect(attendanceRate(member, occurrences, idx)).toEqual({ rate: (1 / 11) * 100, eligible: 11 });
    expect(attendanceRate(member, occurrences, idx, day(11))).toEqual({ rate: 0, eligible: 10 });
    expect(attendanceRate({ ...member, approvedAt: day(29) }, occurrences, idx)).toBeNull();
  });
});
