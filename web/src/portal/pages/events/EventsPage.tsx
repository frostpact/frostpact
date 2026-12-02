import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useEvents } from '@portal/api/events';
import { useT } from '@portal/i18n';
import { PageError } from '@portal/layout/PageError';
import { boundaryDelay, focusedOccurrence, nextBoundary } from '@portal/lib/events';
import { useNow } from '@portal/lib/useNow';
import { Skeleton } from '@shared/ui/Skeleton';
import EventCard from './EventCard';

/**
 * Counts of other people's answers and the job that posts an announcement send no stream event: read again this often
 * while the tab is in view (the query stops in the background and reads again when the focus comes back).
 */
const REFRESH_MS = 60_000;

/** The open occurrences with a countdown, the answers of each and the person's own. */
export default function EventsPage() {
  const t = useT();
  const location = useLocation();
  const query = useEvents(true, REFRESH_MS);
  const now = useNow(30_000);
  const focus = focusedOccurrence(location.search);
  const { refetch } = query;
  const events = query.data;
  // An answer that found its event closed or gone: the card leaves the list, this says why until closed.
  const [gone, setGone] = useState(false);
  const onGone = useCallback(() => setGone(true), []);

  // And when a countdown reaches the hour an announcement goes out or an event starts, once the job has run.
  const boundary = nextBoundary(events, now);
  useEffect(() => {
    const wait = boundaryDelay(boundary, Date.now());
    if (wait === null) return;
    const id = setTimeout(() => void refetch(), wait);
    return () => clearTimeout(id);
  }, [boundary, refetch]);

  // The occurrence a push opened comes into view once, when the list is there.
  const scrolled = useRef<string | null>(null);
  const hasFocused = focus !== null && events?.some((e) => e.occurrenceId === focus) === true;
  useEffect(() => {
    if (!hasFocused || scrolled.current === focus) return;
    scrolled.current = focus;
    document.getElementById(`o-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [hasFocused, focus]);

  return (
    <div className="space-y-4">
      <h1 className="font-display text-xl font-bold text-primary dark:text-white">{t('events.title')}</h1>
      {gone && (
        <div role="alert" className="card flex items-start gap-3 p-4">
          <p className="flex-1 text-sm text-ink">{t('events.gone')}</p>
          <button
            type="button"
            className="text-sm font-medium text-primary underline dark:text-accent"
            onClick={() => setGone(false)}
          >
            {t('common.close')}
          </button>
        </div>
      )}
      {query.isPending && <Skeleton className="h-28 w-full" />}
      {query.isError && !events && <PageError error={query.error} retry={() => void refetch()} />}
      {events?.length === 0 && <p className="card p-5 text-sm text-ink-muted">{t('events.empty')}</p>}
      {events?.map((e) => (
        <EventCard
          key={e.occurrenceId}
          event={e}
          now={now}
          focused={e.occurrenceId === focus}
          onGone={onGone}
        />
      ))}
    </div>
  );
}
