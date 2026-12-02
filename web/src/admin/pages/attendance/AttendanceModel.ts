/**
 * The client side of the attendance page: the server gives the columns, the cells and the rates;
 * rank, order and the KPI filters stay here.
 */
import { useSyncExternalStore } from 'react';
import type { AttendanceColumn, AttendanceMatrix, AttendancePeriod, AttendanceRow, Rank } from '@api/admin';
import { fmtDateShort } from '@shared/lib/format';

export const PERIODS: { key: AttendancePeriod; label: string }[] = [
  { key: '4w', label: 'Last 4 weeks' },
  { key: '8w', label: 'Last 8 weeks' },
];
export type RankFilter = 'all' | 'staff' | 'R3' | 'R2' | 'R1';
export const RANK_FILTERS: { key: RankFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'staff', label: 'Staff R4-R5' },
  { key: 'R3', label: 'R3' },
  { key: 'R2', label: 'R2' },
  { key: 'R1', label: 'R1' },
];
export const rankMatches = (f: RankFilter, r: Rank) =>
  f === 'all' ? true : f === 'staff' ? r === 'R4' || r === 'R5' : r === f;
export type SortKey = 'rank' | 'name' | 'rate-desc' | 'rate-asc';
export const SORTS: { value: SortKey; label: string }[] = [
  { value: 'rank', label: 'Sort: Rank' },
  { value: 'name', label: 'Sort: Name' },
  { value: 'rate-desc', label: 'Sort: Attendance high-low' },
  { value: 'rate-asc', label: 'Sort: Attendance low-high' },
];
/** KPI cards double as filters: members at 100% / under 40% in the period. */
export type RateFilter = 'none' | 'perfect' | 'low';
export const UPCOMING_DAYS = 7;

export interface ColumnTotal {
  count: number;
  of: number;
  word: 'present' | 'going' | 'answered' | null;
}

/** "Bear Trap 1" -> "BT1", "State vs State" -> "SvS", "Crazy Joe" -> "CJ": the short names players use in chat. */
export function shortName(name: string): string {
  const words = name.trim().split(/\s+/);
  if (words.length === 1) return name.length <= 7 ? name : name.slice(0, 6) + '.';
  return words
    .map((w) => (/^\d+$/.test(w) ? w : w.toLowerCase() === 'vs' ? 'v' : w[0].toUpperCase()))
    .join('');
}

export const dateLabel = (c: AttendanceColumn) => fmtDateShort(c.occurrence.startsAt);
/** The first column at or after now: the matrix draws the "today" divider before it. */
export const firstUpcoming = (columns: readonly AttendanceColumn[]) => columns.findIndex((c) => c.upcoming);

/** Present over marked, going over the answers of an ended column not marked yet, answered over the upcoming. */
export function columnTotal(rows: readonly AttendanceRow[], col: AttendanceColumn, ci: number): ColumnTotal {
  if (col.cancelled) return { count: 0, of: 0, word: null };
  let of = 0;
  let count = 0;
  for (const r of rows) {
    const c = r.cells[ci];
    if (c === undefined || c === 'na' || c === 'cancelled' || c === 'notmember') continue;
    of++;
    if (col.ended && col.marked) {
      if (c === 'present') count++;
    } else if (col.ended) {
      if (c === 'going') count++;
    } else if (c !== 'noanswer') count++;
  }
  return { count, of, word: col.ended ? (col.marked ? 'present' : 'going') : 'answered' };
}

/** "3 of 4 events in this period", or "since they joined". */
export function rateTip(r: AttendanceRow): string {
  if (r.counted === 0) return 'No ended events to count yet';
  return `${r.attended} of ${r.counted} events ${r.joinedMidPeriod ? 'since they joined' : 'in this period'}`;
}

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const level = (r: Rank) => Number(r.slice(1));
export function sortRows(rows: AttendanceRow[], sort: SortKey): AttendanceRow[] {
  const byName = (a: AttendanceRow, b: AttendanceRow) => collator.compare(a.nickname, b.nickname);
  const rate = (r: AttendanceRow, empty: number) => (r.rate === null ? empty : r.rate);
  const out = [...rows];
  if (sort === 'name') out.sort(byName);
  else if (sort === 'rank') out.sort((a, b) => level(b.rank) - level(a.rank) || byName(a, b));
  else if (sort === 'rate-desc') out.sort((a, b) => rate(b, -1) - rate(a, -1) || byName(a, b));
  else out.sort((a, b) => rate(a, 101) - rate(b, 101) || byName(a, b));
  return out;
}

export type RowKpis = Omit<AttendanceMatrix['kpis'], 'unmarkedEnded'>;

/** The KPIs of the rows on screen (the rank filter applies): the server's rule on the same rates. */
export function kpisOf(rows: readonly AttendanceRow[]): RowKpis {
  const rates = rows.map((r) => r.rate).filter((r): r is number => r !== null);
  return {
    avgRate: rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null,
    perfect: rates.filter((r) => r >= 99.95).length,
    low: rates.filter((r) => r < 40).length,
  };
}

export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** Phone breakpoint (< 768 px): the matrix is replaced by the "By member" / "By event" lists. */
const PHONE_QUERY = '(max-width: 767px)';
const subscribe = (cb: () => void) => {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mq = window.matchMedia(PHONE_QUERY);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
};
export const useIsPhone = () =>
  useSyncExternalStore(
    subscribe,
    () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(PHONE_QUERY).matches,
    () => false,
  );
