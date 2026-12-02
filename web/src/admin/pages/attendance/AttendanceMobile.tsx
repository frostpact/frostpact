import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, ChevronDown, WandSparkles } from 'lucide-react';
import clsx from 'clsx';
import type { Verdict } from '@api/core';
import type { AttendanceColumn, AttendanceRow } from '@api/admin';
import {
  ATTENDANCE_LABEL,
  AttendanceDotGlyph,
  AttendanceRate,
  MemberAvatar,
  PermissionHint,
  RankChip,
  StatusPill,
} from '@admin/domain';
import { to } from '@admin/routes';
import { fmtTime, fmtWeekday } from '@shared/lib/format';
import { rateTip, type ColumnTotal } from './AttendanceModel';
import { ATTENDANCE_STRIPES } from './AttendanceMatrix';
import { AttendanceMarkSwitch, occurrenceLink } from './AttendancePanels';

/** Phone, "By member": member, rate and the occurrences of the period; tap expands them with their state. */
export function AttendanceByMember({
  rows,
  columns,
  onMark,
}: {
  rows: AttendanceRow[];
  columns: AttendanceColumn[];
  onMark: (row: AttendanceRow, ci: number, present: boolean) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => {
        const expanded = open === r.memberId;
        const items = columns
          .map((c, ci) => ({ c, ci, cell: r.cells[ci] }))
          .filter((x) => x.cell !== 'na')
          .reverse();
        return (
          <li key={r.memberId} className="card overflow-hidden">
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? null : r.memberId)}
              className="flex w-full items-center gap-3 px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60"
            >
              <MemberAvatar name={r.nickname} size="md" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-semibold text-ink">{r.nickname}</span>
                  <RankChip rank={r.rank} size="sm" />
                </span>
                <span className="mt-1 block truncate text-[11px] text-ink-muted">{rateTip(r)}</span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1">
                <AttendanceRate value={r.rate} size="sm" />
                <ChevronDown
                  className={clsx('h-4 w-4 text-ink-faint transition-transform', expanded && 'rotate-180')}
                  aria-hidden
                />
              </span>
            </button>
            {expanded && (
              <div className="border-t border-line bg-surface-muted/40 px-4 pb-3 pt-2">
                {items.length === 0 ? (
                  <p className="py-2 text-xs text-ink-muted">No occurrences in this period.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {items.map(({ c, ci, cell }) => (
                      <li key={c.key} className="py-2.5">
                        <div className="flex items-center gap-3">
                          {cell === 'cancelled' ? (
                            <span
                              className="h-4 w-4 shrink-0 rounded-full border border-line-strong"
                              style={ATTENDANCE_STRIPES}
                              aria-hidden
                            />
                          ) : (
                            <AttendanceDotGlyph state={cell === 'na' ? 'notmember' : cell} size="md" />
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[13px] font-medium text-ink">
                              {c.emoji} {c.eventName}
                            </p>
                            <p className="text-xs text-ink-muted">
                              {fmtWeekday(c.occurrence.startsAt)}, {fmtTime(c.occurrence.startsAt)} ·{' '}
                              {cell === 'cancelled' || cell === 'na' ? 'Cancelled' : ATTENDANCE_LABEL[cell]}
                            </p>
                          </div>
                        </div>
                        {c.ended && cell !== 'cancelled' && cell !== 'na' && cell !== 'notmember' && (
                          <div className="mt-2 pl-7">
                            <AttendanceMarkSwitch
                              size="sm"
                              state={cell}
                              verdict={c.markable}
                              onMark={(p) => onMark(r, ci, p)}
                            />
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex justify-end pt-2">
                  <Link
                    to={to('/members/:id', { id: r.memberId })}
                    className="inline-flex items-center gap-1 text-xs font-medium text-accent-700"
                  >
                    Open member <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Phone, "By event": the occurrences of the period, newest first, with present / answered counts. */
export function AttendanceByEvent({
  columns,
  totals,
  fromAnswers,
  onMarkFromAnswers,
}: {
  columns: AttendanceColumn[];
  totals: ColumnTotal[];
  fromAnswers: (c: AttendanceColumn) => Verdict;
  onMarkFromAnswers: (ci: number) => void;
}) {
  const items = columns.map((c, ci) => ({ c, ci, t: totals[ci] })).reverse();
  return (
    <ul className="space-y-2.5">
      {items.map(({ c, ci, t }) => {
        const pct = t.of > 0 ? (t.count / t.of) * 100 : 0;
        return (
          <li key={c.key} className={clsx('card p-4', c.cancelled && 'opacity-70')}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-ink">
                  {c.emoji} {c.eventName}
                </p>
                <p className="text-xs text-ink-muted">
                  {fmtWeekday(c.occurrence.startsAt)}, {fmtTime(c.occurrence.startsAt)}
                </p>
              </div>
              {c.ended && !c.marked && !c.cancelled ? (
                <span className="chip shrink-0 bg-accent-100 text-primary">
                  <WandSparkles className="h-3 w-3" />
                  Not marked
                </span>
              ) : (
                <StatusPill kind="occurrence" value={c.occurrence.status} />
              )}
            </div>
            {t.word && (
              <div className="mt-3">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="text-ink-muted">
                    {t.word === 'answered'
                      ? 'Answered'
                      : t.word === 'going'
                        ? 'Going (from answers)'
                        : 'Present'}
                  </span>
                  <span className="font-semibold tabular-nums text-ink">
                    {t.count} / {t.of}
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-muted" aria-hidden>
                  <div
                    className={clsx(
                      'h-full rounded-full',
                      t.word === 'present' ? 'bg-att-present' : 'bg-att-going',
                    )}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {c.ended && !c.marked && !c.cancelled && (
                <PermissionHint verdict={fromAnswers(c)}>
                  <button type="button" className="btn-primary btn-sm" onClick={() => onMarkFromAnswers(ci)}>
                    <WandSparkles className="h-3.5 w-3.5" />
                    Mark from answers
                  </button>
                </PermissionHint>
              )}
              <Link to={occurrenceLink(c)} className="btn-outline btn-sm">
                Open occurrence
              </Link>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
