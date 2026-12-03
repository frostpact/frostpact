import { memo, useLayoutEffect, useRef, useState, type FocusEvent, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import { WandSparkles } from 'lucide-react';
import clsx from 'clsx';
import type { AttendanceColumn, AttendanceRow } from '@api/admin';
import { ATTENDANCE_LABEL, AttendanceDotGlyph, AttendanceRate, MemberAvatar, RankChip } from '@admin/domain';
import { OCCURRENCE_STATUS_LABEL } from '@admin/domain/labels';
import { to } from '@admin/routes';
import { fmtPct, fmtTime, fmtWeekday } from '@shared/lib/format';
import { dateLabel, rateTip, shortName, type ColumnTotal } from './AttendanceModel';
import { AttendanceHoverTip, type HoverTip } from './AttendancePopover';

/** Diagonal stripes of cancelled columns (token colours, so they read in both themes). */
export const ATTENDANCE_STRIPES = {
  backgroundImage:
    'repeating-linear-gradient(135deg, rgb(var(--line-strong) / 0.6) 0 1.5px, transparent 1.5px 7px)',
};

export interface AttendanceMatrixProps {
  rows: AttendanceRow[];
  columns: AttendanceColumn[];
  totals: ColumnTotal[];
  average: number | null;
  /** The index of the first upcoming column: the "today" divider goes before it. */
  todayAt: number;
  onCell: (ri: number, ci: number, el: HTMLElement) => void;
  onHeader: (ci: number, el: HTMLElement) => void;
}

const what = (c: AttendanceColumn) => `${c.eventName} · ${dateLabel(c)}`;

/**
 * Members x occurrences. Scrolls inside its card (both axes) with the member column sticky on the left, the rate
 * column sticky on the right, header on top and totals at the bottom. Events are delegated (one handler per table).
 */
export const AttendanceMatrix = memo(function AttendanceMatrix({
  rows,
  columns,
  totals,
  average,
  todayAt,
  onCell,
  onHeader,
}: AttendanceMatrixProps) {
  const tip = useRef<((t: HoverTip | null) => void) | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const headL = useRef<HTMLTableCellElement>(null);
  const headR = useRef<HTMLTableCellElement>(null);
  const [colW, setColW] = useState(60);
  // Fit a whole number of columns between the sticky Member and Rate columns.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      const avail = el.clientWidth - (headL.current?.offsetWidth ?? 0) - (headR.current?.offsetWidth ?? 0);
      const n = Math.max(1, Math.floor(avail / 60));
      setColW(columns.length <= n ? Math.max(60, avail / Math.max(columns.length, 1)) : avail / n);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [columns.length]);
  const showTip = (target: EventTarget | null) => {
    const el = (target as Element | null)?.closest?.('[data-tip]') as HTMLElement | null;
    if (!el) {
      tip.current?.(null);
      return;
    }
    const r = el.getBoundingClientRect();
    tip.current?.({ x: r.left + r.width / 2, y: r.top, label: el.dataset.tip ?? '' });
  };
  const onClick = (e: MouseEvent<HTMLTableElement>) => {
    const t = e.target as Element;
    const cell = t.closest('[data-cell]') as HTMLElement | null;
    if (cell) {
      tip.current?.(null);
      onCell(Number(cell.dataset.r), Number(cell.dataset.c), cell);
      return;
    }
    const head = t.closest('[data-col]') as HTMLElement | null;
    if (head) {
      tip.current?.(null);
      onHeader(Number(head.dataset.col), head);
    }
  };
  const divider = (ci: number) => ci === todayAt && 'border-l-2 border-l-accent-300';

  return (
    <div ref={box} className="relative max-h-[72vh] overflow-auto overscroll-x-contain rounded-b-2xl">
      <table
        className="border-separate border-spacing-0 text-sm"
        onClick={onClick}
        onMouseOver={(e: MouseEvent) => showTip(e.target)}
        onMouseLeave={() => tip.current?.(null)}
        onFocus={(e: FocusEvent) => showTip(e.target)}
        onBlur={() => tip.current?.(null)}
      >
        <caption className="sr-only">Attendance by member and occurrence, oldest occurrence first</caption>
        <thead>
          <tr>
            <th
              ref={headL}
              scope="col"
              className="sticky left-0 top-0 z-30 min-w-[176px] border-b border-r border-line bg-surface px-4 pb-2.5 text-left align-bottom text-xs font-semibold uppercase tracking-wide text-ink-muted lg:min-w-[216px]"
            >
              Member
            </th>
            {columns.map((c, ci) => {
              const status = OCCURRENCE_STATUS_LABEL[c.occurrence.status];
              return (
                <th
                  key={c.key}
                  scope="col"
                  className={clsx(
                    'sticky top-0 z-20 border-b border-line bg-surface p-0 align-bottom font-normal',
                    divider(ci),
                  )}
                  style={{ width: colW, minWidth: colW, ...(c.cancelled ? ATTENDANCE_STRIPES : null) }}
                >
                  <button
                    type="button"
                    data-col={ci}
                    data-att-trigger
                    data-tip={`${c.eventName} · ${fmtWeekday(c.occurrence.startsAt)}, ${fmtTime(c.occurrence.startsAt)} · ${c.ended && !c.marked && !c.cancelled ? 'Ended, not marked' : status}`}
                    className={clsx(
                      'flex w-full flex-col items-center gap-0.5 px-1 pb-2 pt-2.5 transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60',
                      c.cancelled && 'opacity-60',
                    )}
                  >
                    {/* The name of the button is its text (label in name), after the action and the whole event and day. */}
                    <span className="sr-only">{`Open details: ${c.eventName}, ${fmtWeekday(c.occurrence.startsAt)}.`}</span>
                    <span className="text-[15px] leading-none" aria-hidden>
                      {c.emoji}
                    </span>
                    <span className="max-w-full truncate text-[11px] font-semibold text-ink">
                      {shortName(c.eventName)}
                    </span>
                    <span className="text-[11px] tabular-nums text-ink-muted">{dateLabel(c)}</span>
                    {c.ended && !c.marked && !c.cancelled ? (
                      <span className="mt-0.5 inline-flex h-[18px] items-center gap-0.5 rounded-full bg-accent px-1.5 text-[10px] font-semibold text-primary">
                        <WandSparkles className="h-2.5 w-2.5" aria-hidden />
                        Mark
                      </span>
                    ) : (
                      <span
                        className={clsx(
                          'mt-0.5 h-[18px] text-[10px] leading-[18px]',
                          c.cancelled
                            ? 'font-medium text-danger'
                            : c.upcoming
                              ? 'font-medium text-accent-700'
                              : 'text-ink-faint',
                        )}
                      >
                        {status}
                      </span>
                    )}
                  </button>
                </th>
              );
            })}
            <th
              ref={headR}
              scope="col"
              className="sticky right-0 top-0 z-30 min-w-[104px] border-b border-l border-line bg-surface px-3 pb-2.5 text-left align-bottom text-xs font-semibold uppercase tracking-wide text-ink-muted"
            >
              Rate
            </th>
          </tr>
        </thead>
        <MatrixBody rows={rows} columns={columns} todayAt={todayAt} />
        <tfoot>
          <tr>
            <th
              scope="row"
              className="sticky bottom-0 left-0 z-30 border-r border-t border-line bg-surface-muted px-4 py-2 text-left text-xs font-semibold text-ink-muted"
            >
              Per occurrence
            </th>
            {totals.map((t, ci) => {
              const c = columns[ci];
              return (
                <td
                  key={c.key}
                  data-tip={t.word ? `${t.count} / ${t.of} ${t.word}` : 'Cancelled'}
                  className={clsx(
                    'sticky bottom-0 z-20 border-t border-line bg-surface-muted px-1 py-1.5 text-center',
                    divider(ci),
                  )}
                >
                  {t.word ? (
                    <>
                      <span className="block text-xs font-semibold tabular-nums text-ink">
                        {t.count}
                        <span className="font-normal text-ink-faint"> / {t.of}</span>
                      </span>
                      <span
                        className={clsx(
                          'block text-[10px]',
                          t.word === 'going' ? 'text-accent-700' : 'text-ink-muted',
                        )}
                      >
                        {t.word}
                      </span>
                    </>
                  ) : (
                    <span className="text-xs text-ink-faint">—</span>
                  )}
                </td>
              );
            })}
            <td className="sticky bottom-0 right-0 z-30 border-l border-t border-line bg-surface-muted px-3 py-2 text-xs text-ink-muted">
              {average === null ? (
                '—'
              ) : (
                <>
                  Avg <span className="font-semibold text-ink">{fmtPct(average)}</span>
                </>
              )}
            </td>
          </tr>
        </tfoot>
      </table>
      <AttendanceHoverTip bind={tip} />
    </div>
  );
});

const MatrixBody = memo(function MatrixBody({
  rows,
  columns,
  todayAt,
}: {
  rows: AttendanceRow[];
  columns: AttendanceColumn[];
  todayAt: number;
}) {
  return (
    <tbody>
      {rows.map((r, ri) => (
        <tr key={r.memberId} className="group">
          <th
            scope="row"
            className="sticky left-0 z-10 border-b border-r border-line bg-surface px-4 py-1.5 text-left font-normal transition-colors group-hover:bg-surface-muted"
          >
            <Link
              to={to('/members/:id', { id: r.memberId })}
              className="flex min-w-0 items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
            >
              <MemberAvatar name={r.nickname} size="sm" />
              <span
                className="min-w-0 max-w-[96px] truncate text-[13px] font-medium text-ink hover:underline lg:max-w-[132px]"
                title={r.nickname}
              >
                {r.nickname}
              </span>
              <RankChip rank={r.rank} size="sm" />
            </Link>
          </th>
          {r.cells.map((cell, ci) => {
            const c = columns[ci];
            const td = clsx(
              'border-b border-line p-0 text-center transition-colors',
              ci === todayAt && 'border-l-2 border-l-accent-300',
              c.upcoming ? 'bg-surface-muted/40' : 'group-hover:bg-surface-muted/60',
            );
            if (cell === 'cancelled') {
              return (
                <td key={c.key} className={td} style={ATTENDANCE_STRIPES}>
                  <span data-tip={`${what(c)} · Cancelled`} className="block h-9" aria-label="Cancelled" />
                </td>
              );
            }
            if (cell === 'na') {
              const label = `${r.nickname} · ${what(c)} · Event of another alliance`;
              return (
                <td key={c.key} className={td}>
                  <span
                    data-tip={label}
                    className="flex h-9 items-center justify-center text-ink-faint"
                    aria-label={label}
                  >
                    ·
                  </span>
                </td>
              );
            }
            const label = `${r.nickname} · ${what(c)} · ${ATTENDANCE_LABEL[cell]}`;
            if (c.ended && cell !== 'notmember') {
              return (
                <td key={c.key} className={td}>
                  <button
                    type="button"
                    data-cell
                    data-r={ri}
                    data-c={ci}
                    data-tip={label}
                    data-att-trigger
                    aria-label={`${label}. Change`}
                    className="flex h-9 w-full items-center justify-center transition-colors hover:bg-accent-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60"
                  >
                    <AttendanceDotGlyph state={cell} size="md" label={label} />
                  </button>
                </td>
              );
            }
            return (
              <td key={c.key} className={td}>
                <span data-tip={label} className="flex h-9 items-center justify-center">
                  <AttendanceDotGlyph state={cell} size="md" label={label} />
                </span>
              </td>
            );
          })}
          <td className="sticky right-0 z-10 border-b border-l border-line bg-surface px-3 py-1.5 transition-colors group-hover:bg-surface-muted">
            <span data-tip={rateTip(r)} className="block">
              <AttendanceRate value={r.rate} size="sm" />
            </span>
          </td>
        </tr>
      ))}
    </tbody>
  );
});
