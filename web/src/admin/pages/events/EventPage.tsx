/**
 * /events/:id: the event with its next occurrences, the last ended ones with answers and
 * marks, the older ones on request, and its settings. A state event opens to every R4/R5 read-only. After an edit
 * that moved the schedule, the occurrence already announced can be cancelled from here.
 */
import { useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Ban,
  CalendarCheck,
  CalendarClock,
  CalendarX,
  ChevronRight,
  Info,
  Lock,
  Percent,
  TriangleAlert,
} from 'lucide-react';
import type { EventDetail, Occurrence } from '@api/admin';
import { actionFailed, actionFeedback, useCancelOccurrence } from '@admin/api/mutations';
import { useEvent, useEventOccurrences } from '@admin/api/queries';
import { AllianceTag, RecurrenceLabel, recurrenceText, StatusPill } from '@admin/domain';
import { PageError } from '@admin/layout/PageState';
import { to } from '@admin/routes';
import { ApiError } from '@shared/api/client';
import { fmtDateTime, fmtRelative } from '@shared/lib/format';
import {
  Badge,
  Breadcrumb,
  Button,
  Card,
  DataTable,
  EmptyState,
  KpiCard,
  Skeleton,
  type Column,
} from '@shared/ui';
import { EventActionButtons, useEventActions } from './EventsActions';
import {
  ANSWER_LABEL,
  AnswersBar,
  EventEmoji,
  fmtDuration,
  occurrenceHref,
  remindersText,
  totalOf,
} from './EventsShared';

const CRUMB_ROOT = { label: 'Events', to: '/events' };
type Recent = EventDetail['recent'][number];

/** What the editor hands over after a save that moved the schedule: the announcement that stays. */
export interface EventPageState {
  announcedKept?: Occurrence | null;
}

export default function EventPage() {
  const { id = '' } = useParams();
  const query = useEvent(id);
  const back = (
    <Link to={to('/events')} className="btn-primary">
      Back to events
    </Link>
  );
  if (query.isPending) {
    return (
      <div className="space-y-5" aria-busy="true">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (query.isError) {
    const status = query.error instanceof ApiError ? query.error.status : 0;
    if (status === 404 || status === 400) {
      return (
        <div>
          <Breadcrumb items={[CRUMB_ROOT, { label: 'Not found' }]} className="mb-4" />
          <div className="card">
            <EmptyState
              icon={CalendarX}
              title="Event not found"
              text={`There is no event with the identifier "${id}". It may have been deleted.`}
              action={back}
            />
          </div>
        </div>
      );
    }
    if (status === 403) {
      return (
        <div>
          <Breadcrumb items={[CRUMB_ROOT, { label: 'Event' }]} className="mb-4" />
          <div className="card">
            <EmptyState
              icon={Lock}
              title="This belongs to another alliance."
              text="R4 and R5 see the events of their own alliance and the state events."
              action={back}
            />
          </div>
        </div>
      );
    }
    return (
      <div className="card">
        <PageError error={query.error} retry={() => void query.refetch()} />
      </div>
    );
  }
  return <EventView detail={query.data} />;
}

function EventView({ detail }: { detail: EventDetail }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { event: ev, alliance, upcoming, recent, manage } = detail;
  const next = upcoming[0] ?? null;
  const actions = useEventActions(ev, manage, next, () => navigate(to('/events')));
  const kept = (location.state as EventPageState | null)?.announcedKept ?? null;
  const marked = recent.filter((r) => r.occurrence.status !== 'skipped' && r.marked);
  const people = marked.reduce((n, r) => n + totalOf(r.counts), 0);
  const avg = people > 0 ? (marked.reduce((n, r) => n + r.present, 0) / people) * 100 : null;

  return (
    <div>
      <Breadcrumb items={[CRUMB_ROOT, { label: ev.name }]} className="mb-4" />
      <header className="mb-6 flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="flex min-w-0 items-center gap-4">
          <EventEmoji emoji={ev.emoji} size="lg" />
          <div className="min-w-0">
            <h1 className="font-display text-[26px] font-bold leading-tight tracking-tight text-primary">
              {ev.name}
            </h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <StatusPill kind="event" value={ev.status} />
              <RecurrenceLabel recurrence={ev.recurrence} anchorAt={ev.anchorAt} />
              {ev.allianceId === null ? (
                <Badge tone="primary">Whole state</Badge>
              ) : (
                <AllianceTag alliance={alliance ?? undefined} showName />
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <EventActionButtons actions={actions} />
        </div>
      </header>

      {!manage.ok && (
        <p className="mb-5 flex items-start gap-2 rounded-xl bg-surface-muted px-4 py-3 text-[13px] text-ink-muted">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {manage.reason} You can see its occurrences and who answered.
        </p>
      )}
      {kept && kept.id !== null && <KeptBanner eventId={ev.id} name={ev.name} kept={kept} />}
      {detail.stalled && <StalledBanner eventId={ev.id} canEdit={manage.ok} />}

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <KpiCard
          icon={CalendarClock}
          value={next ? fmtRelative(next.startsAt) : '—'}
          label={ev.status === 'paused' ? 'Next occurrence (paused)' : 'Next occurrence'}
          to={next ? occurrenceHref(next) : undefined}
        />
        <KpiCard icon={CalendarCheck} value={detail.ended} label="Ended occurrences" tone="primary" />
        <KpiCard
          icon={Percent}
          value={avg === null ? '—' : `${Math.round(avg)}%`}
          label="Average attendance"
          tone="neutral"
        />
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-6">
          <section aria-labelledby="up-title">
            <h2 id="up-title" className="mb-3 font-display text-[16px] font-semibold text-ink">
              Upcoming <span className="ml-1 text-ink-muted">{upcoming.length}</span>
            </h2>
            <UpcomingTable
              rows={upcoming}
              empty={
                <EmptyState
                  icon={CalendarClock}
                  title="No upcoming occurrence."
                  text={
                    ev.status === 'paused'
                      ? 'The event is paused. Resume it and the next occurrence is scheduled.'
                      : ev.recurrence.kind === 'once'
                        ? 'This event happens only once and it is over.'
                        : 'The next occurrence appears here once the bot schedules it.'
                  }
                />
              }
            />
          </section>
          <section aria-labelledby="past-title">
            <h2 id="past-title" className="mb-3 font-display text-[16px] font-semibold text-ink">
              Past <span className="ml-1 text-ink-muted">{recent.length}</span>
            </h2>
            <PastTable
              rows={recent}
              canMark={manage.ok}
              empty={
                <EmptyState
                  icon={CalendarClock}
                  title="No past occurrences yet."
                  text="Ended and cancelled occurrences are listed here."
                />
              }
            />
            {recent.length === 10 && (
              <Older eventId={ev.id} before={recent[recent.length - 1]?.occurrence.startsAt} />
            )}
          </section>
        </div>
        <aside className="min-w-0">
          <SettingsCard detail={detail} />
        </aside>
      </div>
    </div>
  );
}

/**
 * An active series with no occurrence queued: the bot will not announce it again, and the dates
 * of the recurrence on this page would hide it. Saving the event as it is makes the next occurrence.
 */
function StalledBanner({ eventId, canEdit }: { eventId: string; canEdit: boolean }) {
  return (
    <div
      role="alert"
      className="mb-5 flex flex-col gap-3 rounded-2xl border border-amber-400/70 bg-warning/30 p-4 sm:flex-row sm:items-center"
    >
      <TriangleAlert className="hidden h-5 w-5 shrink-0 text-amber-700 sm:block" aria-hidden />
      <p className="min-w-0 flex-1 text-[13px] text-ink">
        <span className="font-semibold">This series has stopped.</span> No next occurrence is queued, so the
        bot will not announce this event again. Open Edit and press Save changes: saving creates the next
        occurrence.
      </p>
      {canEdit && (
        <Link to={to('/events/:id/edit', { id: eventId })} className="btn-primary btn-sm">
          Edit
        </Link>
      )}
    </div>
  );
}

/** The announcement an edit left at its old date: it stays until the staff cancels it. */
function KeptBanner({ eventId, name, kept }: { eventId: string; name: string; kept: Occurrence }) {
  const navigate = useNavigate();
  const cancel = useCancelOccurrence();
  const [done, setDone] = useState(false);
  if (done || kept.id === null) return null;
  return (
    <div
      role="status"
      className="mb-5 flex flex-col gap-3 rounded-2xl border border-accent-300 bg-accent-50 p-4 sm:flex-row sm:items-center"
    >
      <Info className="hidden h-5 w-5 shrink-0 text-accent-600 sm:block" aria-hidden />
      <p className="min-w-0 flex-1 text-[13px] text-ink">
        The occurrence already announced for {fmtDateTime(kept.startsAt)} stays as it is. Cancel it if it
        should not take place.
      </p>
      <Button
        variant="danger"
        size="sm"
        icon={Ban}
        loading={cancel.isPending}
        onClick={() =>
          cancel.mutate(
            { id: eventId, occurrenceId: kept.id ?? '' },
            {
              onSuccess: (result) => {
                actionFeedback(
                  'Occurrence cancelled',
                  `${name} on ${fmtDateTime(kept.startsAt)} is now Cancelled.`,
                  result,
                );
                setDone(true);
                navigate('.', { replace: true, state: null });
              },
              onError: actionFailed,
            },
          )
        }
      >
        Cancel the announcement
      </Button>
    </div>
  );
}

function SettingsCard({ detail }: { detail: EventDetail }) {
  const ev = detail.event;
  const items: [string, ReactNode][] = [
    ['Repeats', recurrenceText(ev.recurrence, ev.anchorAt)],
    ['First', fmtDateTime(ev.anchorAt)],
    ['Duration', fmtDuration(ev.durationMinutes)],
    ['Reminders', remindersText(ev.reminderOffsets)],
    ['Post ahead', `${ev.postAheadHours} h before the start`],
    ['Mention', ev.mentionRole ? 'On, the alliance role is mentioned' : 'Off'],
    [
      'Answer options',
      ev.rsvpOptions.length ? (
        <span className="flex flex-wrap gap-1.5">
          {ev.rsvpOptions.map((o) => (
            <span key={o} className="chip bg-surface-muted text-ink">
              {o}
            </span>
          ))}
        </span>
      ) : (
        'None, no answer buttons'
      ),
    ],
    ['Channel', <span className="font-mono text-[13px]">#{ev.channelName}</span>],
    ['Created by', ev.createdBy.name],
  ];
  return (
    <Card title="Settings" subtitle="The bot picks the channel by itself.">
      <dl className="divide-y divide-line">
        {items.map(([k, v]) => (
          <div
            key={k}
            className="grid grid-cols-[110px_minmax(0,1fr)] gap-3 py-2.5 text-[13px] first:pt-0 last:pb-0"
          >
            <dt className="text-ink-muted">{k}</dt>
            <dd className="min-w-0 text-ink">{v}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

const dateCell = (o: Occurrence) => (
  <Link
    to={occurrenceHref(o)}
    className="whitespace-nowrap font-medium text-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
  >
    {fmtDateTime(o.startsAt)}
    <span className="block text-xs font-normal text-ink-muted">{fmtRelative(o.startsAt)}</span>
  </Link>
);

function UpcomingTable({ rows, empty }: { rows: Occurrence[]; empty: ReactNode }) {
  const navigate = useNavigate();
  const columns: Column<Occurrence>[] = [
    { key: 'date', header: 'Date', sortValue: (o) => o.startsAt, render: dateCell },
    { key: 'status', header: 'Status', render: (o) => <StatusPill kind="occurrence" value={o.status} /> },
    {
      key: 'answers',
      header: 'Answers',
      render: (o) =>
        o.options.length === 0 ? (
          <span className="text-xs text-ink-muted">No answer buttons</span>
        ) : (
          <span className="text-xs text-ink-muted">{o.options.join(' · ')}</span>
        ),
    },
    {
      key: 'open',
      header: '',
      align: 'right',
      render: (o) => (
        <Link to={occurrenceHref(o)} className="btn-ghost btn-sm whitespace-nowrap">
          Open
          <ChevronRight className="h-4 w-4" />
        </Link>
      ),
    },
  ];
  return (
    <DataTable<Occurrence>
      rows={rows}
      columns={columns}
      rowKey={(o) => `${o.id ?? 'projected'}-${o.startsAt}`}
      pageSize={6}
      empty={empty}
      onRowClick={(o) => navigate(occurrenceHref(o))}
    />
  );
}

function PastTable({ rows, canMark, empty }: { rows: Recent[]; canMark: boolean; empty: ReactNode }) {
  const navigate = useNavigate();
  const columns: Column<Recent>[] = [
    {
      key: 'date',
      header: 'Date',
      sortValue: (r) => r.occurrence.startsAt,
      render: (r) => dateCell(r.occurrence),
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <StatusPill kind="occurrence" value={r.occurrence.status} />,
    },
    {
      key: 'answers',
      header: 'Answers',
      render: (r) =>
        r.occurrence.status === 'skipped' ? (
          <span className="text-ink-faint">—</span>
        ) : r.occurrence.options.length === 0 ? (
          <span className="text-xs text-ink-muted">No answer buttons</span>
        ) : (
          <div className="min-w-[170px]">
            <AnswersBar counts={r.counts} />
            <p className="mt-1 text-xs text-ink-muted">
              <span className="font-medium text-ink">{r.counts.going}</span>{' '}
              {ANSWER_LABEL.going.toLowerCase()} · {r.counts.maybe} maybe · {r.counts.notgoing} not going ·{' '}
              {r.counts.noanswer} no answer
            </p>
          </div>
        ),
    },
    {
      key: 'attendance',
      header: 'Attendance',
      render: (r) =>
        r.occurrence.status === 'skipped' ? (
          <span className="text-ink-faint">—</span>
        ) : r.marked ? (
          <span className="whitespace-nowrap tabular-nums">
            <span className="font-medium">
              {r.present} / {totalOf(r.counts)}
            </span>{' '}
            <span className="text-ink-muted">present</span>
          </span>
        ) : (
          <span className="whitespace-nowrap text-xs text-ink-muted">Not marked yet</span>
        ),
    },
    {
      key: 'open',
      header: '',
      align: 'right',
      render: (r) => (
        <Link to={occurrenceHref(r.occurrence)} className="btn-ghost btn-sm whitespace-nowrap">
          {canMark && r.occurrence.status !== 'skipped' && !r.marked ? 'Mark' : 'Open'}
          <ChevronRight className="h-4 w-4" />
        </Link>
      ),
    },
  ];
  return (
    <DataTable<Recent>
      rows={rows}
      columns={columns}
      rowKey={(r) => r.occurrence.id ?? r.occurrence.startsAt}
      pageSize={10}
      empty={empty}
      onRowClick={(r) => navigate(occurrenceHref(r.occurrence))}
    />
  );
}

/** The occurrences before the last ten, read on request, newest first. */
function Older({ eventId, before }: { eventId: string; before: string | undefined }) {
  const [open, setOpen] = useState(false);
  const query = useEventOccurrences(eventId, before ?? null, open);
  const older = (query.data?.pages ?? []).flatMap((p) => p.occurrences);
  if (!open) {
    return (
      <div className="mt-3 flex justify-center">
        <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
          Show older occurrences
        </Button>
      </div>
    );
  }
  return (
    <div className="mt-3 card p-4">
      {older.length === 0 && !query.isFetching ? (
        <p className="text-[13px] text-ink-muted">No older occurrences.</p>
      ) : (
        <ul className="divide-y divide-line">
          {older.map((o) => (
            <li key={o.id ?? o.startsAt} className="flex items-center justify-between gap-3 py-2 text-[13px]">
              <Link to={occurrenceHref(o)} className="font-medium text-ink hover:underline">
                {fmtDateTime(o.startsAt)}
              </Link>
              <StatusPill kind="occurrence" value={o.status} />
            </li>
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <div className="mt-2 flex justify-center">
          <Button
            variant="ghost"
            size="sm"
            loading={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            Show more
          </Button>
        </div>
      )}
    </div>
  );
}
