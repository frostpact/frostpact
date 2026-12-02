/** Helpers shared by the events pages (list, event, occurrence, editor): texts, the answers bar, the emoji tile. */
import clsx from 'clsx';
import type { AnswerCounts, AnswerKind, Occurrence } from '@api/admin';
import { to } from '@admin/routes';

export const fmtDuration = (min: number) =>
  min < 60 ? `${min} min` : min % 60 === 0 ? `${min / 60} h` : `${Math.floor(min / 60)} h ${min % 60} min`;

/** "30, 10 and 0 min before" */
export function remindersText(offsets: readonly number[]): string {
  if (offsets.length === 0) return 'No reminders';
  const sorted = [...offsets].sort((a, b) => b - a).map(String);
  const last = sorted.pop() as string;
  return `${sorted.length ? `${sorted.join(', ')} and ${last}` : last} min before`;
}

export const ANSWER_LABEL: Record<AnswerKind, string> = {
  going: 'Going',
  maybe: 'Maybe',
  notgoing: 'Not going',
  noanswer: 'No answer',
};
export const ANSWER_ORDER: AnswerKind[] = ['going', 'maybe', 'notgoing', 'noanswer'];
const ANSWER_BG: Record<AnswerKind, string> = {
  going: 'bg-att-going',
  maybe: 'bg-amber-400',
  notgoing: 'bg-att-notgoing',
  noanswer: 'bg-att-noanswer',
};

export const totalOf = (counts: AnswerCounts) => ANSWER_ORDER.reduce((n, k) => n + counts[k], 0);

/** The page of an occurrence of the bot; a date the recurrence gives has no page yet (the event's). */
export const occurrenceHref = (o: Occurrence) =>
  o.id === null
    ? to('/events/:id', { id: o.eventId })
    : to('/events/:id/occurrences/:occurrenceId', { id: o.eventId, occurrenceId: o.id });

/** Stacked bar of the four answer groups. The text legend is optional: the bar alone carries an aria-label. */
export function AnswersBar({
  counts,
  legend = false,
  className,
}: {
  counts: AnswerCounts;
  legend?: boolean;
  className?: string;
}) {
  const total = totalOf(counts);
  const label = ANSWER_ORDER.map((k) => `${ANSWER_LABEL[k]} ${counts[k]}`).join(', ');
  return (
    <div className={className}>
      <div
        role="img"
        aria-label={label}
        className="flex h-2 w-full overflow-hidden rounded-full bg-surface-muted"
      >
        {total > 0 &&
          ANSWER_ORDER.map(
            (k) =>
              counts[k] > 0 && (
                <span
                  key={k}
                  className={clsx('h-full', ANSWER_BG[k])}
                  style={{ width: `${(counts[k] / total) * 100}%` }}
                />
              ),
          )}
      </div>
      {legend && (
        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-ink-muted">
          {ANSWER_ORDER.map((k) => (
            <span key={k} className="inline-flex items-center gap-1.5">
              <span className={clsx('h-2 w-2 rounded-full', ANSWER_BG[k])} aria-hidden />
              <span className="font-medium text-ink">{counts[k]}</span> {ANSWER_LABEL[k].toLowerCase()}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Emoji tile in front of an event name. */
export function EventEmoji({ emoji, size = 'md' }: { emoji: string; size?: 'md' | 'lg' }) {
  return (
    <span
      aria-hidden
      className={clsx(
        'inline-flex shrink-0 items-center justify-center rounded-xl bg-accent-50',
        size === 'lg' ? 'h-14 w-14 text-3xl' : 'h-11 w-11 text-2xl',
      )}
    >
      {emoji}
    </span>
  );
}
