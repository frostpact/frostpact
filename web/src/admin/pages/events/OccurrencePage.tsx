/**
 * /events/:id/occurrences/:occurrenceId: the answers of one occurrence and, once it ended,
 * the attendance marked by the staff. A state occurrence opens to every R4/R5 with the members of every alliance,
 * read-only.
 */
import { Link, useParams } from 'react-router-dom';
import { Ban, CalendarX, ExternalLink, Info, Lock } from 'lucide-react';
import type { OccurrenceDetail } from '@api/admin';
import { useOccurrence } from '@admin/api/queries';
import { StatusPill } from '@admin/domain';
import { PageError } from '@admin/layout/PageState';
import { to } from '@admin/routes';
import { ApiError } from '@shared/api/client';
import { fmtDateTime, fmtRelative } from '@shared/lib/format';
import { Breadcrumb, EmptyState, Skeleton } from '@shared/ui';
import { AnswersBar, EventEmoji, fmtDuration, totalOf } from './EventsShared';
import { AnswerGroups } from './OccurrenceAnswers';
import { AttendanceSection } from './OccurrenceAttendance';

const CRUMB_ROOT = { label: 'Events', to: '/events' };

export default function OccurrencePage() {
  const { id = '', occurrenceId = '' } = useParams();
  const query = useOccurrence(occurrenceId);
  const back = (
    <Link to={to('/events/:id', { id })} className="btn-primary">
      Back to the event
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
  const status = query.isError && query.error instanceof ApiError ? query.error.status : 0;
  // The occurrence of another event under this path is not found either.
  if (status === 404 || status === 400 || (query.data && query.data.occurrence.eventId !== id)) {
    return (
      <div>
        <Breadcrumb items={[CRUMB_ROOT, { label: 'Not found' }]} className="mb-4" />
        <div className="card">
          <EmptyState
            icon={CalendarX}
            title="Occurrence not found"
            text={`There is no occurrence "${occurrenceId}" of this event. It may have been deleted with its event.`}
            action={back}
          />
        </div>
      </div>
    );
  }
  if (status === 403) {
    return (
      <div>
        <Breadcrumb items={[CRUMB_ROOT, { label: 'Occurrence' }]} className="mb-4" />
        <div className="card">
          <EmptyState
            icon={Lock}
            title="This belongs to another alliance."
            text="R4 and R5 see the events of their own alliance and the state events."
            action={
              <Link to={to('/events')} className="btn-primary">
                Back to events
              </Link>
            }
          />
        </div>
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className="card">
        <PageError error={query.error} retry={() => void query.refetch()} />
      </div>
    );
  }
  return <OccurrenceView detail={query.data} />;
}

function OccurrenceView({ detail }: { detail: OccurrenceDetail }) {
  // `ended` is the server's (closed, or announced and past its end), never the clock of the browser.
  const { event: ev, occurrence: occ, counts, ended } = detail;
  const total = totalOf(counts);
  const answered = total - counts.noanswer;

  return (
    <div>
      <Breadcrumb
        items={[
          CRUMB_ROOT,
          { label: ev.name, to: to('/events/:id', { id: ev.id }) },
          { label: fmtDateTime(occ.startsAt) },
        ]}
        className="mb-4"
      />
      <header className="mb-6 flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="flex min-w-0 items-center gap-4">
          <EventEmoji emoji={ev.emoji} size="lg" />
          <div className="min-w-0">
            <p className="text-[13px] font-medium text-ink-muted">{ev.name}</p>
            <h1 className="font-display text-[26px] font-bold leading-tight tracking-tight text-primary">
              {fmtDateTime(occ.startsAt)}
            </h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-ink-muted">
              <StatusPill kind="occurrence" value={occ.status} />
              <span>{fmtRelative(occ.startsAt)}</span>
              <span>{fmtDuration(ev.durationMinutes)}</span>
            </div>
          </div>
        </div>
        <Link to={to('/events/:id', { id: ev.id })} className="btn-outline">
          <ExternalLink className="h-4 w-4" />
          Event settings
        </Link>
      </header>

      {occ.status === 'skipped' ? (
        <div role="status" className="card flex items-start gap-4 border-danger/30 bg-danger/5 p-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-danger/10 text-danger">
            <Ban className="h-5 w-5" aria-hidden />
          </span>
          <div>
            <h2 className="font-display text-[16px] font-semibold text-ink">Cancelled</h2>
            <p className="mt-1 text-[13px] text-ink-muted">
              This occurrence was skipped. Members were told it is cancelled and no answers are collected. The
              next occurrence is not affected.
            </p>
            <Link to={to('/events/:id', { id: ev.id })} className="btn-outline btn-sm mt-3">
              See the other occurrences
            </Link>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {occ.status === 'scheduled' && (
            <p className="flex items-start gap-2 rounded-xl bg-accent-50 px-4 py-3 text-[13px] text-ink">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent-600" aria-hidden />
              Not posted yet. The bot posts it {ev.postAheadHours} h before the start, on{' '}
              {fmtDateTime(detail.postAt)}.
            </p>
          )}
          {occ.options.length > 0 && (
            <div className="card p-5">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-display text-[16px] font-semibold text-ink">Answers</h2>
                <p className="text-[13px] text-ink-muted">
                  {answered} of {total} members answered
                  {occ.status === 'posted' && !ended ? ', answers are still open' : ''}
                </p>
              </div>
              <AnswersBar counts={counts} legend />
            </div>
          )}
          <AnswerGroups detail={detail} />
          {ended && <AttendanceSection detail={detail} />}
        </div>
      )}
    </div>
  );
}
