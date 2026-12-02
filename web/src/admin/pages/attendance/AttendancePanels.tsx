import { Link } from 'react-router-dom';
import { ArrowUpRight, Check, WandSparkles, X } from 'lucide-react';
import clsx from 'clsx';
import type { Verdict } from '@api/core';
import type { AttendanceColumn, AttendanceRow, AttendanceState } from '@api/admin';
import {
  ATTENDANCE_LABEL,
  AttendanceDotGlyph,
  MemberAvatar,
  PermissionHint,
  RankChip,
  StatusPill,
} from '@admin/domain';
import { OCCURRENCE_STATUS_LABEL } from '@admin/domain/labels';
import { to } from '@admin/routes';
import { fmtTime, fmtWeekday } from '@shared/lib/format';
import { occurrenceHref } from '@admin/pages/events/EventsShared';
import type { ColumnTotal } from './AttendanceModel';

export const occurrenceLink = (c: AttendanceColumn) => occurrenceHref(c.occurrence);
export const statusShort = (c: AttendanceColumn) =>
  c.ended && !c.marked && !c.cancelled ? 'Not marked' : OCCURRENCE_STATUS_LABEL[c.occurrence.status];

/** Present / Absent segmented switch, used in the cell popover and in the phone list. */
export function AttendanceMarkSwitch({
  state,
  verdict,
  onMark,
  size = 'md',
}: {
  state: AttendanceState;
  verdict: Verdict;
  onMark: (present: boolean) => void;
  size?: 'sm' | 'md';
}) {
  const btn = (present: boolean) => {
    const active = present ? state === 'present' : state === 'absent';
    const Icon = present ? Check : X;
    return (
      <button
        type="button"
        aria-pressed={active}
        onClick={() => onMark(present)}
        className={clsx(
          'inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
          size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-9 px-3 text-sm',
          active
            ? present
              ? 'bg-att-present text-white shadow-card'
              : 'bg-surface text-danger shadow-card ring-1 ring-danger/40'
            : 'text-ink-muted hover:bg-surface hover:text-ink',
        )}
      >
        <Icon className={size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'} aria-hidden />
        {present ? 'Present' : 'Absent'}
      </button>
    );
  };
  return (
    <PermissionHint verdict={verdict}>
      <div
        role="group"
        aria-label="Mark attendance"
        className="inline-flex w-full gap-1 rounded-xl bg-surface-muted p-1"
      >
        {btn(true)}
        {btn(false)}
      </div>
    </PermissionHint>
  );
}

/** Popover content of a matrix cell of an ended occurrence. */
export function AttendanceCellPanel({
  row,
  col,
  state,
  onMark,
}: {
  row: AttendanceRow;
  col: AttendanceColumn;
  state: AttendanceState;
  onMark: (present: boolean) => void;
}) {
  const marked = state === 'present' || state === 'absent';
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2.5">
        <MemberAvatar name={row.nickname} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 truncate text-sm font-semibold text-ink">
            <span className="truncate">{row.nickname}</span>
            <RankChip rank={row.rank} size="sm" />
          </p>
          <p className="truncate text-xs text-ink-muted">
            {col.emoji} {col.eventName} · {fmtWeekday(col.occurrence.startsAt)},{' '}
            {fmtTime(col.occurrence.startsAt)}
          </p>
        </div>
      </div>
      <div className="rounded-xl bg-surface-muted px-2.5 py-2 text-xs">
        <p className="text-ink-muted">Now</p>
        <p className="mt-0.5 inline-flex items-center gap-1.5 font-medium text-ink">
          <AttendanceDotGlyph state={state} size="sm" />
          {ATTENDANCE_LABEL[state]}
        </p>
      </div>
      <div>
        <p className="mb-1.5 text-xs font-medium text-ink-muted">Mark attendance</p>
        <AttendanceMarkSwitch state={state} verdict={col.markable} onMark={onMark} />
        <p className="mt-1.5 text-[11px] text-ink-faint">
          {marked ? 'Marked by the staff.' : 'Not marked yet: the dot shows the answer.'}
        </p>
      </div>
      <div className="flex items-center justify-between border-t border-line pt-2.5">
        <Link
          to={to('/members/:id', { id: row.memberId })}
          className="text-xs font-medium text-ink-muted hover:text-ink"
        >
          Open member
        </Link>
        <Link
          to={occurrenceLink(col)}
          className="inline-flex items-center gap-1 text-xs font-medium text-accent-700 hover:underline"
        >
          Open occurrence <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    </div>
  );
}

const COUNT_ORDER: AttendanceState[] = ['present', 'absent', 'going', 'maybe', 'notgoing', 'noanswer'];

/** Popover content of a column header: details, counts by state, Mark from answers, link to the occurrence. */
export function AttendanceColumnPanel({
  col,
  total,
  counts,
  fromAnswers,
  onMarkFromAnswers,
}: {
  col: AttendanceColumn;
  total: ColumnTotal;
  counts: Partial<Record<AttendanceState, number>>;
  fromAnswers: Verdict;
  onMarkFromAnswers: () => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink">
            {col.emoji} {col.eventName}
          </p>
          <p className="text-xs text-ink-muted">
            {fmtWeekday(col.occurrence.startsAt)}, {fmtTime(col.occurrence.startsAt)}
          </p>
        </div>
        <StatusPill kind="occurrence" value={col.occurrence.status} />
      </div>
      {col.cancelled ? (
        <p className="text-xs text-ink-muted">
          This occurrence was cancelled: it does not count for attendance.
        </p>
      ) : (
        <>
          <p className="text-sm text-ink">
            <span className="font-semibold tabular-nums">
              {total.count} / {total.of}
            </span>{' '}
            {total.word}
            {col.ended && !col.marked ? ' (not marked yet)' : ''}
          </p>
          <ul className="flex flex-wrap gap-x-3 gap-y-1.5">
            {COUNT_ORDER.filter((s) => (counts[s] ?? 0) > 0).map((s) => (
              <li key={s} className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
                <AttendanceDotGlyph state={s} size="sm" />
                {ATTENDANCE_LABEL[s]} <span className="font-semibold tabular-nums text-ink">{counts[s]}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {col.ended && !col.marked && !col.cancelled && (
        <div className="rounded-xl bg-accent-50 p-2.5">
          <p className="mb-2 text-xs text-ink">Nobody is marked yet.</p>
          <PermissionHint verdict={fromAnswers}>
            <button type="button" className="btn-primary btn-sm w-full" onClick={onMarkFromAnswers}>
              <WandSparkles className="h-3.5 w-3.5" />
              Mark from answers
            </button>
          </PermissionHint>
          <p className="mt-1.5 text-[11px] text-ink-muted">
            Going = present, everyone else = absent. You can correct single cells after.
          </p>
        </div>
      )}
      {col.occurrence.id !== null && (
        <div className="flex justify-end border-t border-line pt-2.5">
          <Link
            to={occurrenceLink(col)}
            className="inline-flex items-center gap-1 text-xs font-medium text-accent-700 hover:underline"
          >
            Open occurrence <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}
    </div>
  );
}
