import type {
  AttendanceCell,
  AttendanceMatrix,
  AttendanceRow,
  OccurrenceDetail,
  PersonRow,
} from '@api/admin';

const counts = (cell: AttendanceCell) => cell !== 'na' && cell !== 'cancelled' && cell !== 'notmember';

/** The totals of an occurrence from its people (the server's rule: present, absent, the rest not marked). */
function withTotals(detail: OccurrenceDetail, people: PersonRow[]): OccurrenceDetail {
  const present = people.filter((p) => p.attendance === 'present').length;
  const absent = people.filter((p) => p.attendance === 'absent').length;
  return {
    ...detail,
    people,
    present,
    absent,
    unmarked: people.length - present - absent,
    marked: people.some((p) => p.mark !== null),
  };
}

/**
 * The occurrence as it is once a mark is saved, before the server says so (the one
 * optimistic change): the person is present or absent and the totals follow.
 */
export function occurrenceWithMark(
  detail: OccurrenceDetail,
  memberId: string,
  present: boolean,
): OccurrenceDetail {
  const people = detail.people.map((p) =>
    p.memberId !== memberId
      ? p
      : {
          ...p,
          attendance: present ? ('present' as const) : ('absent' as const),
          mark: {
            present,
            markedBy: p.mark?.markedBy ?? { id: 'system', name: 'You' },
            markedAt: new Date().toISOString(),
          },
        },
  );
  return withTotals(detail, people);
}

/** The occurrence with the row the server gave back after a mark. */
export function occurrenceWithRow(detail: OccurrenceDetail, row: PersonRow): OccurrenceDetail {
  return withTotals(
    detail,
    detail.people.map((p) => (p.memberId === row.memberId ? row : p)),
  );
}

/** A row of the matrix counted again from its cells: the ended occurrences it could attend, present or going. */
function recountRow(row: AttendanceRow, ended: readonly boolean[]): AttendanceRow {
  let attended = 0;
  let counted = 0;
  let endedHere = 0;
  row.cells.forEach((cell, i) => {
    if (!ended[i] || cell === 'na' || cell === 'cancelled') return;
    endedHere++;
    if (!counts(cell)) return;
    counted++;
    if (cell === 'present' || cell === 'going') attended++;
  });
  return {
    ...row,
    attended,
    counted,
    rate: counted > 0 ? (attended / counted) * 100 : null,
    joinedMidPeriod: counted < endedHere,
  };
}

/** The KPIs of a matrix from its rows and columns (the server's rule). */
function recountKpis(matrix: AttendanceMatrix): AttendanceMatrix {
  const rates = matrix.rows.map((r) => r.rate).filter((r): r is number => r !== null);
  return {
    ...matrix,
    kpis: {
      avgRate: rates.length > 0 ? rates.reduce((n, r) => n + r, 0) / rates.length : null,
      perfect: rates.filter((r) => r >= 99.95).length,
      low: rates.filter((r) => r < 40).length,
      unmarkedEnded: matrix.columns.filter((c) => c.ended && !c.cancelled && !c.marked).length,
    },
  };
}

/** The matrix as it is once a mark is saved, before the server says so: the cell, its column, the rate, the KPIs. */
export function matrixWithMark(
  matrix: AttendanceMatrix,
  occurrenceId: string,
  memberId: string,
  present: boolean,
): AttendanceMatrix {
  const col = matrix.columns.findIndex((c) => c.occurrence.id === occurrenceId);
  if (col < 0) return matrix;
  const ended = matrix.columns.map((c) => c.ended);
  return recountKpis({
    ...matrix,
    columns: matrix.columns.map((c, i) => (i === col ? { ...c, marked: true } : c)),
    rows: matrix.rows.map((r) =>
      r.memberId !== memberId || !counts(r.cells[col] ?? 'na')
        ? r
        : recountRow(
            { ...r, cells: r.cells.map((cell, i) => (i === col ? (present ? 'present' : 'absent') : cell)) },
            ended,
          ),
    ),
  });
}
