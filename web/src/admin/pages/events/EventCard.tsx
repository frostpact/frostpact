/** One event of the list view: card with next occurrence, reminders, mention, status, answers and the "..." menu. */
import { Link, useNavigate } from 'react-router-dom';
import {
  Bell,
  CalendarClock,
  Megaphone,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  SkipForward,
  Trash2,
} from 'lucide-react';
import type { EventListItem } from '@api/admin';
import { AllianceTag, PermissionHint, RecurrenceLabel, StatusPill } from '@admin/domain';
import { to } from '@admin/routes';
import { fmtDateTime, fmtRelative } from '@shared/lib/format';
import { Badge, Dropdown } from '@shared/ui';
import { useEventActions } from './EventsActions';
import { AnswersBar, EventEmoji, remindersText, totalOf } from './EventsShared';

export function EventCard({ item }: { item: EventListItem }) {
  const navigate = useNavigate();
  const { event: ev, alliance, next, nextCounts } = item;
  const a = useEventActions(ev, item.manage, next);
  const total = nextCounts ? totalOf(nextCounts) : 0;
  const answered = nextCounts ? total - nextCounts.noanswer : 0;

  const menu = (
    <PermissionHint verdict={a.manage}>
      <Dropdown
        trigger={
          <span className="btn-ghost btn-sm !px-2">
            <MoreHorizontal className="h-4 w-4" aria-hidden />
            <span className="sr-only">Actions for {ev.name}</span>
          </span>
        }
        items={[
          { label: 'Edit', icon: Pencil, onClick: () => navigate(a.editHref) },
          { label: a.paused ? 'Resume' : 'Pause', icon: a.paused ? Play : Pause, onClick: a.toggleStatus },
          { label: 'Skip next', icon: SkipForward, onClick: a.askSkip },
          { label: '', divider: true, onClick: () => undefined },
          { label: 'Delete event', icon: Trash2, danger: true, onClick: a.askDelete },
        ]}
      />
    </PermissionHint>
  );

  return (
    <article className="card relative flex flex-col gap-4 p-5 transition-shadow hover:shadow-pop">
      <div className="flex items-start gap-3">
        <EventEmoji emoji={ev.emoji} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-display text-[16px] font-semibold leading-6 text-ink">
            <Link
              to={to('/events/:id', { id: ev.id })}
              className="rounded after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
            >
              {ev.name}
            </Link>
          </h2>
          <RecurrenceLabel recurrence={ev.recurrence} anchorAt={ev.anchorAt} />
        </div>
        <div className="relative z-10 shrink-0">{menu}</div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <StatusPill kind="event" value={ev.status} />
        {item.stalled && <Badge tone="warning">No next occurrence</Badge>}
        {ev.allianceId === null ? (
          <Badge tone="primary">Whole state</Badge>
        ) : (
          <AllianceTag alliance={alliance ?? undefined} />
        )}
      </div>

      <dl className="grid gap-2.5 text-[13px]">
        <div className="flex items-start gap-2.5">
          <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" aria-hidden />
          <dt className="sr-only">Next occurrence</dt>
          <dd className="min-w-0 text-ink">
            {ev.status === 'paused' ? (
              <span className="text-ink-muted">Paused, nothing is posted until you resume.</span>
            ) : next ? (
              <>
                {fmtDateTime(next.startsAt)}{' '}
                <span className="text-ink-muted">· {fmtRelative(next.startsAt)}</span>
              </>
            ) : (
              <span className="text-ink-muted">No upcoming occurrence.</span>
            )}
          </dd>
        </div>
        <div className="flex items-start gap-2.5">
          <Bell className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" aria-hidden />
          <dt className="sr-only">Reminders</dt>
          <dd className="text-ink">{remindersText(ev.reminderOffsets)}</dd>
        </div>
        <div className="flex items-start gap-2.5">
          <Megaphone className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" aria-hidden />
          <dt className="sr-only">Mention</dt>
          <dd className="text-ink">
            Mention{' '}
            {ev.mentionRole ? (
              <span className="font-medium">on</span>
            ) : (
              <span className="text-ink-muted">off</span>
            )}
          </dd>
        </div>
      </dl>

      <div className="mt-auto border-t border-line pt-3">
        {ev.rsvpOptions.length === 0 ? (
          <p className="text-xs text-ink-muted">No answer buttons on this event.</p>
        ) : nextCounts && ev.status === 'active' ? (
          <>
            <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-ink">Answers, next occurrence</span>
              <span className="text-ink-muted">
                {answered} of {total} answered
              </span>
            </div>
            <AnswersBar counts={nextCounts} legend />
          </>
        ) : (
          <p className="text-xs text-ink-muted">
            {ev.status === 'paused' ? 'Answers return when the event is resumed.' : 'No answers to show.'}
          </p>
        )}
      </div>
      {a.dialogs}
    </article>
  );
}
export default EventCard;
