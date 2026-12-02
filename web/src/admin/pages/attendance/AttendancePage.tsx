/**
 * /attendance: the members of the alliance in scope over the occurrences of the
 * period, with the staff's marks; state events are columns too. ?period=8w ?event={id} ?rank= ?sort=
 * ?alliance={id} (Admins).
 */
import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarCheck,
  CalendarX,
  Download,
  Lock,
  Percent,
  TriangleAlert,
  Trophy,
  UserX,
  WandSparkles,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import type { Verdict } from '@api/core';
import type { AttendanceColumn, AttendancePeriod, AttendanceRow, AttendanceState } from '@api/admin';
import { actionFailed, useMarkAttendance, useMarkFromAnswers } from '@admin/api/mutations';
import { attendanceExportPath, useAttendance, useEvents } from '@admin/api/queries';
import { AttendanceLegend, PermissionHint } from '@admin/domain';
import { PageError } from '@admin/layout/PageState';
import { useScope } from '@admin/lib/scope';
import { to } from '@admin/routes';
import { feedback } from '@admin/store/ui';
import { ApiError } from '@shared/api/client';
import { fmtPct, fmtRelative, fmtWeekday } from '@shared/lib/format';
import { EmptyState, KpiCard, PageHeader, Select, Skeleton, Tabs } from '@shared/ui';
import {
  columnTotal,
  dateLabel,
  firstUpcoming,
  kpisOf,
  PERIODS,
  plural,
  RANK_FILTERS,
  rankMatches,
  SORTS,
  sortRows,
  UPCOMING_DAYS,
  useIsPhone,
  type RankFilter,
  type RateFilter,
  type SortKey,
} from './AttendanceModel';
import { AttendanceMatrix } from './AttendanceMatrix';
import { AttendanceByEvent, AttendanceByMember } from './AttendanceMobile';
import { AttendanceCellPanel, AttendanceColumnPanel, occurrenceLink } from './AttendancePanels';
import { AttendancePopover } from './AttendancePopover';

type Pop =
  | { kind: 'cell'; memberId: string; key: string; el: HTMLElement }
  | { kind: 'col'; key: string; el: HTMLElement }
  | null;

const KPI_CLS =
  'h-full max-sm:!gap-3 max-sm:!p-3.5 max-sm:[&>span:first-child]:!h-9 max-sm:[&>span:first-child]:!w-9 max-sm:[&_.truncate]:!whitespace-normal';
const NO_BUTTONS = 'This event has no answer buttons: mark each member by hand.';
const isPeriod = (v: string | null): v is AttendancePeriod => PERIODS.some((p) => p.key === v);
const isRank = (v: string | null): v is RankFilter => RANK_FILTERS.some((r) => r.key === v);
const isSort = (v: string | null): v is SortKey => SORTS.some((s) => s.value === v);

/** Mark from answers needs the managers of the event, an ended occurrence and answer buttons. */
const fromAnswersVerdict = (c: AttendanceColumn): Verdict =>
  !c.markable.ok
    ? c.markable
    : c.occurrence.options.length === 0
      ? { ok: false, reason: NO_BUTTONS }
      : { ok: true };

export default function AttendancePage() {
  const { admin, alliances } = useScope();
  const [params, setParams] = useSearchParams();
  const isPhone = useIsPhone();
  const [rateFilter, setRateFilter] = useState<RateFilter>('none');
  const [phoneView, setPhoneView] = useState<'member' | 'event'>('member');
  const [pop, setPop] = useState<Pop>(null);
  const mark = useMarkAttendance();
  const fromAnswers = useMarkFromAnswers();

  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v === null || v === '') next.delete(k);
    else next.set(k, v);
    setParams(next, { replace: true });
  };
  const period: AttendancePeriod = isPeriod(params.get('period'))
    ? (params.get('period') as AttendancePeriod)
    : '4w';
  const rank: RankFilter = isRank(params.get('rank')) ? (params.get('rank') as RankFilter) : 'all';
  const sort: SortKey = isSort(params.get('sort')) ? (params.get('sort') as SortKey) : 'rank';
  const eventParam = params.get('event') ?? '';
  const allianceParam = admin ? (params.get('alliance') ?? '') : '';

  const events = useEvents(allianceParam === '' ? {} : { alliance: allianceParam });
  const query = useAttendance({
    ...(allianceParam !== '' && { alliance: allianceParam }),
    ...(eventParam !== '' && { event: eventParam }),
    ...(period !== '4w' && { period }),
  });
  const matrix = query.data;
  const columns = useMemo(() => matrix?.columns ?? [], [matrix]);
  const allRows = useMemo(() => matrix?.rows ?? [], [matrix]);
  const rankCounts = useMemo(
    () =>
      Object.fromEntries(
        RANK_FILTERS.map((f) => [f.key, allRows.filter((r) => rankMatches(f.key, r.rank)).length]),
      ) as Record<RankFilter, number>,
    [allRows],
  );
  const rankRows = useMemo(() => allRows.filter((r) => rankMatches(rank, r.rank)), [allRows, rank]);
  const kpi = useMemo(() => kpisOf(rankRows), [rankRows]);
  const rows = useMemo(() => {
    const v =
      rateFilter === 'perfect'
        ? rankRows.filter((r) => r.rate !== null && r.rate >= 99.95)
        : rateFilter === 'low'
          ? rankRows.filter((r) => r.rate !== null && r.rate < 40)
          : rankRows;
    return sortRows(v, sort);
  }, [rankRows, rateFilter, sort]);
  const totals = useMemo(() => columns.map((c, ci) => columnTotal(rows, c, ci)), [columns, rows]);
  const average = useMemo(() => kpisOf(rows).avgRate, [rows]);
  const counted = columns.filter((c) => !c.cancelled);
  const endedCount = columns.filter((c) => c.ended).length;
  const unmarked = columns.filter((c) => c.ended && !c.marked && !c.cancelled);

  const rowsRef = useRef<AttendanceRow[]>(rows);
  rowsRef.current = rows;
  const colsRef = useRef<AttendanceColumn[]>(columns);
  colsRef.current = columns;
  const onCell = useCallback((ri: number, ci: number, el: HTMLElement) => {
    const r = rowsRef.current[ri];
    const c = colsRef.current[ci];
    if (!r || !c) return;
    setPop((p) =>
      p?.kind === 'cell' && p.memberId === r.memberId && p.key === c.key
        ? null
        : { kind: 'cell', memberId: r.memberId, key: c.key, el },
    );
  }, []);
  const onHeader = useCallback((ci: number, el: HTMLElement) => {
    const c = colsRef.current[ci];
    if (!c) return;
    setPop((p) => (p?.kind === 'col' && p.key === c.key ? null : { kind: 'col', key: c.key, el }));
  }, []);
  const closePop = useCallback(() => setPop(null), []);

  const doMark = (row: AttendanceRow, col: AttendanceColumn, present: boolean) => {
    if (!col.markable.ok || col.occurrence.id === null) return;
    mark.mutate(
      { occurrenceId: col.occurrence.id, memberId: row.memberId, present },
      {
        onSuccess: () =>
          feedback(
            'Attendance marked',
            `${row.nickname} marked ${present ? 'present' : 'absent'} at ${col.eventName} · ${dateLabel(col)}.`,
          ),
      },
    );
    setPop(null);
  };
  const doMarkFromAnswers = (col: AttendanceColumn) => {
    if (!fromAnswersVerdict(col).ok || col.occurrence.id === null) return;
    fromAnswers.mutate(
      { occurrenceId: col.occurrence.id },
      {
        onSuccess: (detail) =>
          feedback(
            'Attendance marked from answers',
            `${col.eventName} · ${dateLabel(col)}: ${detail.present} present, ${detail.absent} absent. Click a dot to correct it.`,
          ),
        onError: actionFailed,
      },
    );
    setPop(null);
  };
  const clearFilters = () => {
    setRateFilter('none');
    setParam('rank', null);
  };

  if (query.isError) {
    const status = query.error instanceof ApiError ? query.error.status : 0;
    const back = (
      <Link to={to('/attendance')} className="btn-outline btn-sm">
        <ArrowLeft className="h-4 w-4" />
        Back to attendance
      </Link>
    );
    if (status === 404) {
      return (
        <div className="card">
          <EmptyState
            icon={CalendarX}
            title="This event no longer exists."
            text="It may have been deleted with all its occurrences."
            action={back}
          />
        </div>
      );
    }
    if (status === 403) {
      return (
        <div className="card">
          <EmptyState
            icon={Lock}
            title="This belongs to another alliance."
            text="You can only see the attendance of your own alliance."
            action={back}
          />
        </div>
      );
    }
    return (
      <div className="card">
        <PageError error={query.error} retry={() => void query.refetch()} />
      </div>
    );
  }

  let popover = null;
  if (pop) {
    const ci = columns.findIndex((c) => c.key === pop.key);
    const col = columns[ci];
    if (col && pop.kind === 'cell') {
      const row = rows.find((r) => r.memberId === pop.memberId);
      const cell = row?.cells[ci];
      if (row && cell && cell !== 'na' && cell !== 'cancelled') {
        popover = (
          <AttendancePopover anchor={pop.el} onClose={closePop} label={`Attendance of ${row.nickname}`}>
            <AttendanceCellPanel row={row} col={col} state={cell} onMark={(p) => doMark(row, col, p)} />
          </AttendancePopover>
        );
      }
    } else if (col && pop.kind === 'col') {
      const counts: Partial<Record<AttendanceState, number>> = {};
      for (const r of rows) {
        const c = r.cells[ci];
        if (c !== undefined && c !== 'na' && c !== 'cancelled') counts[c] = (counts[c] ?? 0) + 1;
      }
      popover = (
        <AttendancePopover anchor={pop.el} onClose={closePop} label={`${col.eventName} ${dateLabel(col)}`}>
          <AttendanceColumnPanel
            col={col}
            total={totals[ci] ?? { count: 0, of: 0, word: null }}
            counts={counts}
            fromAnswers={fromAnswersVerdict(col)}
            onMarkFromAnswers={() => doMarkFromAnswers(col)}
          />
        </AttendancePopover>
      );
    }
  }

  const eventOptions = [
    { value: '', label: 'All events' },
    ...(events.data ?? []).map((i) => ({
      value: i.event.id,
      label: `${i.event.emoji} ${i.event.name}${i.event.allianceId === null ? ' · State' : admin && i.alliance ? ` · ${i.alliance.tag}` : ''}${i.event.status === 'paused' ? ' (paused)' : ''}`,
    })),
  ];
  const kpiToggle = (key: Exclude<RateFilter, 'none'>) => ({
    role: 'button' as const,
    tabIndex: 0,
    'aria-pressed': rateFilter === key,
    onClick: () => setRateFilter(rateFilter === key ? 'none' : key),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setRateFilter(rateFilter === key ? 'none' : key);
      }
    },
    className: clsx(
      'cursor-pointer rounded-2xl transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
      rateFilter === key && 'ring-2 ring-accent',
    ),
  });
  const latestUnmarked = unmarked[unmarked.length - 1];
  const activeEvent = (events.data ?? []).find((i) => i.event.id === eventParam)?.event;

  return (
    <div className="min-w-0 space-y-5">
      <PageHeader
        title="Attendance"
        count={matrix ? rows.length : undefined}
        subtitle="Who answered and who showed up, event by event"
        actions={
          // The matrix as CSV: the period, the event and the rank of the page, times in UTC.
          <a
            href={attendanceExportPath({
              ...(allianceParam !== '' && { alliance: allianceParam }),
              ...(eventParam !== '' && { event: eventParam }),
              ...(period !== '4w' && { period }),
              ...(rank !== 'all' && { rank }),
            })}
            download
            className="btn-outline"
          >
            <Download className="h-4 w-4" />
            Export CSV
          </a>
        }
        className="!mb-0"
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <KpiCard
          icon={Percent}
          value={kpi.avgRate === null ? '—' : fmtPct(kpi.avgRate)}
          label="Average attendance"
          tone="primary"
          className={KPI_CLS}
        />
        <KpiCard
          icon={CalendarCheck}
          value={counted.length}
          label="Occurrences in the period"
          tone="accent"
          className={KPI_CLS}
        />
        <div {...kpiToggle('perfect')} title="Show only members at 100%">
          <KpiCard
            icon={Trophy}
            value={kpi.perfect}
            label="Members at 100%"
            tone="accent"
            className={clsx(KPI_CLS, 'hover:shadow-pop')}
          />
        </div>
        <div {...kpiToggle('low')} title="Show only members under 40%">
          <KpiCard
            icon={TriangleAlert}
            value={kpi.low}
            label="Members under 40%"
            tone="neutral"
            className={clsx(KPI_CLS, 'hover:shadow-pop')}
          />
        </div>
      </div>

      <section className="card space-y-3 p-4" aria-label="Filters">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Event"
            className="w-full sm:w-64"
            options={eventOptions}
            value={eventParam}
            onChange={(e) => setParam('event', e.target.value || null)}
          />
          {admin && (
            <Select
              aria-label="Alliance"
              className="w-full sm:w-48"
              value={allianceParam}
              options={[
                { value: '', label: 'All alliances' },
                ...alliances.map((a) => ({ value: a.id, label: `[${a.tag}] ${a.name}` })),
              ]}
              onChange={(e) => {
                const next = new URLSearchParams(params);
                if (e.target.value === '') next.delete('alliance');
                else next.set('alliance', e.target.value);
                next.delete('event');
                setParams(next, { replace: true });
              }}
            />
          )}
          <Tabs
            items={PERIODS.map((p) => ({ key: p.key, label: p.label }))}
            value={period}
            onChange={(k) => setParam('period', k === '4w' ? null : k)}
          />
          <Select
            aria-label="Sort"
            className="w-full sm:ml-auto sm:w-60"
            options={SORTS}
            value={sort}
            onChange={(e) => setParam('sort', e.target.value === 'rank' ? null : e.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Tabs
            items={RANK_FILTERS.map((f) => ({ key: f.key, label: f.label, count: rankCounts[f.key] }))}
            value={rank}
            onChange={(k) => setParam('rank', k === 'all' ? null : k)}
          />
          {rateFilter !== 'none' && (
            <button
              type="button"
              onClick={() => setRateFilter('none')}
              aria-label={`Remove filter ${rateFilter === 'perfect' ? 'Members at 100%' : 'Members under 40%'}`}
              className="chip bg-accent-100 text-primary hover:bg-accent-200"
            >
              {rateFilter === 'perfect' ? 'Members at 100%' : 'Members under 40%'}
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line pt-3">
          <AttendanceLegend compact />
          <span className="text-xs text-ink-muted">Present and Absent are marked by the staff</span>
        </div>
      </section>

      {latestUnmarked && (
        <section
          className="card flex flex-wrap items-center gap-3 border-accent-300 bg-accent-50 p-4"
          aria-label="Not marked yet"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent text-primary">
            <WandSparkles className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink">
              {latestUnmarked.emoji} {latestUnmarked.eventName} ·{' '}
              {fmtWeekday(latestUnmarked.occurrence.startsAt)} is not marked yet
            </p>
            <p className="text-xs text-ink-muted">
              Ended {fmtRelative(latestUnmarked.occurrence.startsAt)}. Mark from answers sets Going as present
              and everyone else as absent.
              {unmarked.length > 1 &&
                ` ${plural(unmarked.length - 1, 'other ended occurrence')} ${unmarked.length - 1 === 1 ? 'is' : 'are'} not marked either.`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link to={occurrenceLink(latestUnmarked)} className="btn-ghost btn-sm">
              Review answers <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
            <PermissionHint verdict={fromAnswersVerdict(latestUnmarked)}>
              <button
                type="button"
                className="btn-primary btn-sm"
                onClick={() => doMarkFromAnswers(latestUnmarked)}
              >
                <WandSparkles className="h-3.5 w-3.5" />
                Mark from answers
              </button>
            </PermissionHint>
          </div>
        </section>
      )}

      {query.isPending ? (
        <Skeleton className="h-96 w-full" />
      ) : allRows.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={UserX}
            title="No members yet."
            text="Approved members of this alliance show up here."
            action={
              <Link to={to('/requests')} className="btn-outline btn-sm">
                Open requests
              </Link>
            }
          />
        </div>
      ) : columns.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={CalendarX}
            title={activeEvent ? 'No occurrences yet for this event.' : 'No occurrences in this period.'}
            text="Pick a longer period or another event."
            action={
              <Link to={to('/events')} className="btn-outline btn-sm">
                Open events
              </Link>
            }
          />
        </div>
      ) : rows.length === 0 ? (
        <div className="card">
          <EmptyState
            title="Nobody matches these filters."
            action={
              <button type="button" className="btn-outline btn-sm" onClick={clearFilters}>
                Clear filters
              </button>
            }
          />
        </div>
      ) : isPhone ? (
        <div className="space-y-3">
          <Tabs
            items={[
              { key: 'member', label: 'By member', count: rows.length },
              { key: 'event', label: 'By event', count: columns.length },
            ]}
            value={phoneView}
            onChange={(k) => setPhoneView(k as 'member' | 'event')}
          />
          {phoneView === 'member' ? (
            <AttendanceByMember
              rows={rows}
              columns={columns}
              onMark={(r, ci, p) => doMark(r, columns[ci], p)}
            />
          ) : (
            <AttendanceByEvent
              columns={columns}
              totals={totals}
              fromAnswers={fromAnswersVerdict}
              onMarkFromAnswers={(ci) => doMarkFromAnswers(columns[ci])}
            />
          )}
        </div>
      ) : (
        <section className="card min-w-0 overflow-hidden" aria-label="Attendance matrix">
          <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-5 py-3">
            <div className="min-w-0">
              <h2 className="font-display text-[15px] font-semibold text-ink">
                {activeEvent ? `${activeEvent.emoji} ${activeEvent.name}` : 'All events'}
              </h2>
              <p className="text-xs text-ink-muted">
                {plural(rows.length, 'member')} · {plural(endedCount, 'ended occurrence')}, then the next{' '}
                {UPCOMING_DAYS} days · oldest first · times in UTC
              </p>
            </div>
            <p className="text-xs text-ink-muted">
              Click a dot of an ended occurrence to mark it, or a column to see its details.
            </p>
          </header>
          <AttendanceMatrix
            rows={rows}
            columns={columns}
            totals={totals}
            average={average}
            todayAt={firstUpcoming(columns)}
            onCell={onCell}
            onHeader={onHeader}
          />
        </section>
      )}
      {popover}
    </div>
  );
}
