/**
 * Activity (/activity): the log of the bot, newest first, 40 rows at a time. An Admin
 * sees every row; an R4 or R5 the rows of their alliance and the transfers into it (the rows written before the
 * log had the alliance are the Admins').
 */
import { useMemo, useState } from 'react';
import { Activity as ActivityIcon, Bot, SearchX } from 'lucide-react';
import clsx from 'clsx';
import type { ActivityEntry, ActivityGroup } from '@api/admin';
import { useActivity } from '@admin/api/queries';
import { errorText, PageError } from '@admin/layout/PageState';
import { useScope } from '@admin/lib/scope';
import { fmtDateShort, fmtDateTime, fmtRelative } from '@shared/lib/format';
import { useDebounced } from '@shared/lib/useDebounced';
import { Avatar, EmptyState, PageHeader, SearchInput, Select, Skeleton, Tooltip } from '@shared/ui';
import { ActivityDrawer } from './ActivityDrawer';
import { ACTIVITY_GROUPS, dayKey, describe, GROUP_ICON, groupOf, viaText } from './ActivityModel';

const DAY_MS = 86_400_000;

export default function ActivityPage() {
  const { admin, alliance } = useScope();
  const [group, setGroup] = useState<ActivityGroup | 'all'>('all');
  const [actor, setActor] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<ActivityEntry | null>(null);
  const search = useDebounced(q.trim(), 300);
  const query = useActivity({
    ...(group !== 'all' && { group }),
    ...(actor !== '' && { actor }),
    ...(search !== '' && { q: search }),
  });

  const pages = query.data?.pages ?? [];
  const first = pages[0];
  const entries = useMemo(() => pages.flatMap((p) => p.entries), [pages]);
  const days = useMemo(() => {
    const out: { key: string; items: ActivityEntry[] }[] = [];
    for (const e of entries) {
      const k = dayKey(e.at);
      const last = out[out.length - 1];
      if (last && last.key === k) last.items.push(e);
      else out.push({ key: k, items: [e] });
    }
    return out;
  }, [entries]);

  const today = dayKey(new Date().toISOString());
  const yesterday = dayKey(new Date(Date.now() - DAY_MS).toISOString());
  const dayLabel = (k: string) =>
    k === today ? 'Today' : k === yesterday ? 'Yesterday' : fmtDateShort(`${k}T12:00:00Z`);
  const filtered = group !== 'all' || actor !== '' || q !== '';
  const reset = () => {
    setGroup('all');
    setActor('');
    setQ('');
  };
  const groups = ACTIVITY_GROUPS.filter((g) => admin || !g.adminOnly);
  const subtitle = admin
    ? 'Everything staff and the bot did, newest first.'
    : 'You see the activity of your alliance.';

  const pill = (key: ActivityGroup | 'all', label: string, count: number) => (
    <button
      key={key}
      type="button"
      onClick={() => setGroup(key)}
      aria-pressed={group === key}
      className={clsx(
        'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
        group === key
          ? 'border-primary bg-primary text-white'
          : 'border-line bg-surface text-ink-muted hover:border-line-strong hover:text-ink',
      )}
    >
      {label}
      <span
        className={clsx(
          'rounded-full px-1.5 text-[11px] tabular-nums',
          group === key ? 'bg-white/20 text-white' : 'bg-surface-muted text-ink-muted',
        )}
      >
        {count}
      </span>
    </button>
  );

  if (query.isError && !first) return <PageError error={query.error} retry={() => void query.refetch()} />;

  return (
    <div>
      <PageHeader title="Activity" count={first?.counts.all} subtitle={subtitle} />

      <div className="mb-4 flex flex-wrap gap-2">
        {pill('all', 'All', first?.counts.all ?? 0)}
        {groups.map((g) => pill(g.key, g.label, first?.counts[g.key] ?? 0))}
      </div>
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center">
        <SearchInput value={q} onChange={setQ} placeholder="Search activity…" className="sm:w-80" />
        <Select
          aria-label="Actor"
          value={actor}
          onChange={(e) => setActor(e.target.value)}
          className="sm:w-56"
          options={[
            { value: '', label: 'All actors' },
            ...(first?.actors ?? []).map((a) => ({ value: a.id, label: a.name })),
          ]}
        />
        {filtered && (
          <button type="button" className="btn-ghost btn-sm self-start sm:self-auto" onClick={reset}>
            Clear filters
          </button>
        )}
      </div>

      {query.isPending ? (
        <div className="space-y-3" aria-busy="true">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : entries.length === 0 ? (
        <div className="card">
          {filtered ? (
            <EmptyState
              icon={SearchX}
              title="Nothing matches these filters."
              text="Try another group or actor, or clear the search."
              action={
                <button type="button" className="btn-outline btn-sm" onClick={reset}>
                  Clear filters
                </button>
              }
            />
          ) : (
            <EmptyState
              icon={ActivityIcon}
              title="No activity yet."
              text="Actions of staff and the bot show up here."
            />
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {days.map((day) => (
            <section key={day.key}>
              <h2 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                {dayLabel(day.key)}
              </h2>
              <ul className="card divide-y divide-line overflow-hidden">
                {day.items.map((e) => {
                  const Icon = GROUP_ICON[groupOf(e.action)];
                  const desc = describe(e);
                  const tag = e.allianceId === null ? null : (alliance(e.allianceId)?.tag ?? '?');
                  const via = viaText(e.via);
                  return (
                    <li key={e.id}>
                      <button
                        type="button"
                        onClick={() => setOpen(e)}
                        className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60"
                      >
                        {/* The name of the button is the text of the row (label in name), after "Open details:". */}
                        <span className="sr-only">Open details: </span>
                        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-100 text-primary">
                          <Icon className="h-4 w-4" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-sm leading-snug text-ink">
                            {desc.system ? (
                              <>
                                <span className="font-semibold">system:</span> {desc.text}
                              </>
                            ) : (
                              <>
                                <span className="font-semibold">{desc.actor}</span> {desc.text}
                              </>
                            )}
                          </span>
                          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
                            <span className="inline-flex items-center gap-1.5">
                              {/* The name follows: the picture says nothing more. */}
                              <span aria-hidden className="inline-flex">
                                {e.actor.id === 'system' ? (
                                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-surface-muted text-ink-muted">
                                    <Bot className="h-3 w-3" />
                                  </span>
                                ) : (
                                  <Avatar name={e.actor.name} size="xs" />
                                )}
                              </span>
                              {e.actor.name}
                            </span>
                            <span aria-hidden>·</span>
                            <Tooltip label={fmtDateTime(e.at)}>
                              <span>{fmtRelative(e.at)}</span>
                            </Tooltip>
                            {admin && tag !== null && (
                              <>
                                <span aria-hidden>·</span>
                                <span className="font-mono">[{tag}]</span>
                              </>
                            )}
                            {via !== null && (
                              <>
                                <span aria-hidden>·</span>
                                <span>{via}</span>
                              </>
                            )}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {query.hasNextPage && (
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                className="btn-outline"
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                Show more
              </button>
              {/* The rows already shown stay; the button tries again. */}
              {query.isFetchNextPageError && !query.isFetchingNextPage && (
                <p role="alert" className="text-center text-[13px] text-danger">
                  Could not load more. {errorText(query.error)}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <ActivityDrawer
        entry={open}
        alliance={open?.allianceId ? alliance(open.allianceId) : undefined}
        onClose={() => setOpen(null)}
      />
    </div>
  );
}
