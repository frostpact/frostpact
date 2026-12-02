import { useId } from 'react';
import clsx from 'clsx';
import type { PortalEvent } from '@api/portal';
import { useLanguage, useT } from '@portal/i18n';
import { countdown, countdownText, durationText, recurrenceText } from '@portal/lib/events';
import Badge from '@shared/ui/Badge';
import EventAnswers from './EventAnswers';

/** One open occurrence: name, when, the countdown, how it repeats and the answers. */
export default function EventCard({
  event,
  now,
  focused,
  onGone,
}: {
  event: PortalEvent;
  now: Date;
  focused: boolean;
  onGone: () => void;
}) {
  const t = useT();
  const language = useLanguage();
  const titleId = useId();
  const when = new Intl.DateTimeFormat(language, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(event.startsAt));
  return (
    <article
      id={`o-${event.occurrenceId}`}
      aria-labelledby={titleId}
      aria-current={focused ? 'true' : undefined}
      className={clsx('card space-y-3 p-4', focused && 'ring-2 ring-accent')}
    >
      <div className="flex items-start justify-between gap-3">
        <h2 id={titleId} className="min-w-0 text-base font-semibold break-words text-ink">
          <span aria-hidden="true">{event.emoji} </span>
          {event.name}
        </h2>
        <Badge tone="neutral">{event.allianceTag ?? t('events.state')}</Badge>
      </div>
      <div className="text-sm">
        <time dateTime={event.startsAt} className="text-ink">
          {when}
        </time>
        <span className="text-ink-muted">
          {' · '}
          {countdownText(countdown(event.startsAt, event.durationMinutes, now), language, t)}
        </span>
      </div>
      <p className="text-xs text-ink-muted">
        {durationText(event.durationMinutes, language)} ·{' '}
        {recurrenceText(event.recurrence, event.startsAt, language, t)}
      </p>
      <EventAnswers event={event} onGone={onGone} />
    </article>
  );
}
