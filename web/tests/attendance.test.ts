import { describe, expect, it } from 'vitest';
import type { AttendanceColumn, AttendanceMatrix } from '@api/admin';
import { matrixWithMark } from '@admin/lib/attendance';

const column = (id: string, ended: boolean): AttendanceColumn => ({
  key: id,
  occurrence: {
    id,
    eventId: '7',
    startsAt: '2026-11-22T18:00:00.000Z',
    status: ended ? 'done' : 'scheduled',
    options: [],
  },
  eventId: '7',
  eventName: 'Bear Trap 1',
  emoji: '🐻',
  ended,
  cancelled: false,
  upcoming: !ended,
  marked: false,
  markable: { ok: true },
});

describe('matrixWithMark', () => {
  const matrix: AttendanceMatrix = {
    period: '4w',
    columns: [column('1', true), column('2', true), column('3', false)],
    rows: [
      {
        memberId: 'new',
        nickname: 'New',
        rank: 'R1',
        allianceId: '1',
        rate: 0,
        attended: 0,
        counted: 1,
        joinedMidPeriod: true,
        cells: ['notmember', 'noanswer', 'noanswer'],
      },
      {
        memberId: 'old',
        nickname: 'Old',
        rank: 'R3',
        allianceId: '1',
        rate: 50,
        attended: 1,
        counted: 2,
        joinedMidPeriod: false,
        cells: ['going', 'notgoing', 'noanswer'],
      },
    ],
    kpis: { avgRate: 25, perfect: 0, low: 1, unmarkedEnded: 2 },
  };

  it('counts the rate of the member again from the ended cells, and the KPIs from the rows', () => {
    const marked = matrixWithMark(matrix, '2', 'old', true);
    expect(marked.rows[1]).toMatchObject({
      cells: ['going', 'present', 'noanswer'],
      attended: 2,
      counted: 2,
      rate: 100,
    });
    expect(marked.kpis).toEqual({ avgRate: 50, perfect: 1, low: 1, unmarkedEnded: 1 });
    expect(marked.rows[0]).toBe(matrix.rows[0]);
  });

  it('leaves alone a cell that does not count: before the member joined, or another occurrence', () => {
    expect(matrixWithMark(matrix, '1', 'new', true).rows[0]?.cells).toEqual([
      'notmember',
      'noanswer',
      'noanswer',
    ]);
    expect(matrixWithMark(matrix, '99', 'old', true)).toBe(matrix);
  });
});
