/**
 * /events: the events of the staff member's alliance and the state events (read-only for
 * R4/R5), as cards or as the next 7 days. URL: ?view=week ?status=active|paused ?alliance={id}|state
 */
import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { CalendarDays, CalendarPlus, CirclePause, Plus, Radio } from 'lucide-react';
import { useEvents } from '@admin/api/queries';
import { PageError } from '@admin/layout/PageState';
import { useScope } from '@admin/lib/scope';
import { to } from '@admin/routes';
import { fmtDateShort } from '@shared/lib/format';
import { EmptyState, KpiCard, PageHeader, Select, Skeleton, Tabs } from '@shared/ui';
import { EventCard } from './EventCard';
import { weekOccurrences, weekStart, WeekView } from './EventsWeek';

type View = 'list' | 'week';
type Filter = 'all' | 'active' | 'paused';
const DAY_MS = 86_400_000;

export default function EventsPage() {
  const { admin, alliances } = useScope();
  const [params, setParams] = useSearchParams();
  const view: View = params.get('view') === 'week' ? 'week' : 'list';
  const filter: Filter =
    params.get('status') === 'active' ? 'active' : params.get('status') === 'paused' ? 'paused' : 'all';
  const scopeParam = params.get('alliance') ?? '';
  const scopeValue = scopeParam === 'state' || alliances.some((a) => a.id === scopeParam) ? scopeParam : '';
  const patch = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') p.delete(k);
      else p.set(k, v);
    }
    setParams(p, { replace: true });
  };
  // The status is filtered here: the pills count every event of the scope.
  const query = useEvents(scopeValue === '' ? {} : { alliance: scopeValue });
  const events = useMemo(() => query.data ?? [], [query.data]);
  const counts = {
    all: events.length,
    active: events.filter((i) => i.event.status === 'active').length,
    paused: events.filter((i) => i.event.status === 'paused').length,
  };
  const weekCount = weekOccurrences(events.filter((i) => i.event.status === 'active')).filter(
    (x) => x.occurrence.status !== 'skipped',
  ).length;
  const shown = filter === 'all' ? events : events.filter((i) => i.event.status === filter);

  const newButton = (
    <Link to={to('/events/new')} className="btn-primary">
      <Plus className="h-4 w-4" />
      New event
    </Link>
  );
  const pills: { key: Filter; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'active', label: 'Active' },
    { key: 'paused', label: 'Paused' },
  ];
  const scopeOptions = [
    { value: '', label: admin ? 'Every alliance and the state' : 'My alliance and the state' },
    ...alliances.map((a) => ({ value: a.id, label: `[${a.tag}] ${a.name}` })),
    { value: 'state', label: 'State events' },
  ];
  const start = weekStart();

  return (
    <div>
      <PageHeader
        title="Events"
        count={query.data ? events.length : undefined}
        subtitle={
          admin
            ? 'Every alliance and the state events. Times are UTC.'
            : 'Recurring events of your alliance and of the state. Times are UTC.'
        }
        actions={newButton}
      />

      <div className="mb-5 grid gap-4 sm:grid-cols-3">
        <KpiCard icon={Radio} value={query.data ? counts.active : '—'} label="Active events" />
        <KpiCard
          icon={CalendarDays}
          value={query.data ? weekCount : '—'}
          label="Occurrences in the next 7 days"
          tone="primary"
          to={to('/events') + '?view=week'}
        />
        <KpiCard
          icon={CirclePause}
          value={query.data ? counts.paused : '—'}
          label="Paused events"
          tone="neutral"
          to={counts.paused > 0 ? to('/events') + '?status=paused' : undefined}
        />
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Tabs
            items={[
              { key: 'list', label: 'List' },
              { key: 'week', label: 'This week' },
            ]}
            value={view}
            onChange={(k) => patch({ view: k === 'week' ? 'week' : null })}
          />
          <Select
            aria-label="Alliance"
            className="w-full sm:w-64"
            options={scopeOptions}
            value={scopeValue}
            onChange={(e) => patch({ alliance: e.target.value })}
          />
        </div>
        {view === 'list' && (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by status">
            {pills.map((p) => (
              <button
                key={p.key}
                type="button"
                aria-pressed={filter === p.key}
                onClick={() => patch({ status: p.key === 'all' ? null : p.key })}
                className={clsx(
                  'inline-flex h-8 items-center gap-2 rounded-full border px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
                  filter === p.key
                    ? 'border-accent bg-accent text-primary'
                    : 'border-line bg-surface text-ink-muted hover:bg-surface-muted hover:text-ink',
                )}
              >
                {p.label}
                <span
                  className={clsx(
                    'inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold',
                    filter === p.key ? 'bg-primary/10' : 'bg-surface-muted',
                  )}
                >
                  {counts[p.key]}
                </span>
              </button>
            ))}
          </div>
        )}
        {view === 'week' && (
          <p className="text-[13px] text-ink-muted">
            {fmtDateShort(new Date(start))} to {fmtDateShort(new Date(start + 6 * DAY_MS))}, UTC
          </p>
        )}
      </div>

      {query.isPending ? (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-64 w-full" />
          ))}
        </div>
      ) : query.isError ? (
        <div className="card">
          <PageError error={query.error} retry={() => void query.refetch()} />
        </div>
      ) : view === 'week' ? (
        <WeekView items={events} showAlliance={admin} />
      ) : shown.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={CalendarPlus}
            title={events.length === 0 ? 'No events yet.' : `No ${filter} events.`}
            text={
              events.length === 0
                ? 'Create the first event and the bot posts it, reminds members and collects their answers.'
                : 'Try another filter.'
            }
            action={
              events.length === 0 ? (
                newButton
              ) : (
                <button type="button" className="btn-outline" onClick={() => patch({ status: null })}>
                  Show all events
                </button>
              )
            }
          />
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {shown.map((item) => (
            <EventCard key={item.event.id} item={item} />
          ))}
        </div>
      )}
    </div>
  );
}
