/** "This week" view: the next 7 days from today (UTC), one column per day on desktop, one row per day on phones. */
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { CalendarOff } from 'lucide-react';
import type { EventListItem, Occurrence } from '@api/admin';
import { AllianceTag, StatusPill } from '@admin/domain';
import { fmtTime, fmtWeekday } from '@shared/lib/format';
import { Badge } from '@shared/ui';
import { occurrenceHref } from './EventsShared';

const DAY_MS = 86_400_000;

/** 00:00 UTC of today: the first day of the week view (the server counts the 7 days from it). */
export const weekStart = (now = new Date()) =>
  Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

/** Every occurrence of the next 7 days, rows and dates of the recurrence, soonest first. */
export function weekOccurrences(
  items: readonly EventListItem[],
): { occurrence: Occurrence; item: EventListItem }[] {
  return items
    .flatMap((item) => item.upcoming.map((occurrence) => ({ occurrence, item })))
    .sort((a, b) => a.occurrence.startsAt.localeCompare(b.occurrence.startsAt));
}

export function WeekView({ items, showAlliance }: { items: EventListItem[]; showAlliance: boolean }) {
  const start = weekStart();
  const list = weekOccurrences(items);
  const days = Array.from({ length: 7 }, (_, i) => start + i * DAY_MS);

  return (
    <div className="grid gap-3 md:grid-cols-4 lg:grid-cols-7">
      {days.map((day, i) => {
        const today = list.filter(
          (x) => Date.parse(x.occurrence.startsAt) >= day && Date.parse(x.occurrence.startsAt) < day + DAY_MS,
        );
        return (
          <section
            key={day}
            aria-label={fmtWeekday(new Date(day))}
            className={clsx(
              'card flex flex-col gap-2 p-3',
              i === 0 && 'border-accent-300 ring-1 ring-accent/40',
            )}
          >
            <header className="flex items-center justify-between gap-2 px-1">
              <h3 className="font-display text-[13px] font-semibold text-ink">{fmtWeekday(new Date(day))}</h3>
              {i === 0 && <Badge tone="accent">Today</Badge>}
            </header>
            {today.length === 0 ? (
              <p className="flex items-center gap-2 rounded-xl bg-surface-muted/60 px-3 py-3 text-xs text-ink-muted">
                <CalendarOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
                No events
              </p>
            ) : (
              today.map(({ occurrence: o, item }) => {
                const ev = item.event;
                const cancelled = o.status === 'skipped';
                const isNext =
                  item.next !== null && item.next.startsAt === o.startsAt && item.nextCounts !== null;
                return (
                  <Link
                    key={`${ev.id}-${o.startsAt}`}
                    to={occurrenceHref(o)}
                    className={clsx(
                      'rounded-xl border border-line bg-surface p-2.5 transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
                      (cancelled || ev.status === 'paused') && 'opacity-70',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-ink-muted">
                      <span className="font-medium tabular-nums text-ink">{fmtTime(o.startsAt)}</span>
                      {showAlliance && item.alliance && <AllianceTag alliance={item.alliance} />}
                    </div>
                    <div
                      className={clsx(
                        'mt-1 flex items-center gap-1.5 text-[13px] font-medium text-ink',
                        cancelled && 'line-through',
                      )}
                    >
                      <span aria-hidden>{ev.emoji}</span>
                      <span className="truncate">{ev.name}</span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                      {cancelled || o.status === 'done' ? (
                        <StatusPill kind="occurrence" value={o.status} />
                      ) : ev.status === 'paused' ? (
                        <StatusPill kind="event" value="paused" />
                      ) : o.options.length === 0 ? (
                        <span>No answer buttons</span>
                      ) : isNext && item.nextCounts ? (
                        <span>
                          <span className="font-medium text-ink">{item.nextCounts.going}</span> going ·{' '}
                          {item.nextCounts.maybe} maybe
                        </span>
                      ) : (
                        <StatusPill kind="occurrence" value={o.status} />
                      )}
                    </div>
                  </Link>
                );
              })
            )}
          </section>
        );
      })}
    </div>
  );
}
