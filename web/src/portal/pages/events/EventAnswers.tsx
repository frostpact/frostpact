import type { PortalEvent } from '@api/portal';
import { useAnswer } from '@portal/api/events';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { answerChanges, answerGone } from '@portal/lib/events';
import { Button } from '@shared/ui/Button';

/** The answers of an occurrence: one button per option, the chosen one pressed; before the announcement, when they open. */
export default function EventAnswers({
  event,
  compact = false,
  onGone,
}: {
  event: PortalEvent;
  compact?: boolean;
  /** The Events page: an answer that finds the event closed or gone is said at the top of the page. */
  onGone?: () => void;
}) {
  const t = useT();
  const answer = useAnswer(onGone);
  if (event.options.length === 0) return <p className="text-sm text-ink-muted">{t('events.noAnswers')}</p>;
  if (event.status === 'scheduled' && event.answersFrom !== null) {
    return <p className="text-sm text-ink-muted">{t('events.answersFrom', { at: event.answersFrom })}</p>;
  }
  // The page already says it at the top: the card does not say it twice.
  const saidAbove = onGone !== undefined && answerGone(answer.error);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {event.options.map((option, i) => (
          <Button
            key={`${i}-${option}`}
            size={compact ? 'sm' : 'md'}
            variant={event.mine === option ? 'primary' : 'outline'}
            aria-pressed={event.mine === option}
            aria-label={t('events.answer', { option, count: event.counts[i] ?? 0 })}
            // Not `disabled`: a disabled button loses the focus while the answer is on its way.
            aria-disabled={answer.isPending || undefined}
            className="aria-disabled:cursor-wait aria-disabled:opacity-60"
            onClick={() => {
              if (answer.isPending) return;
              // The option already chosen: nothing to send.
              if (answerChanges(event, i)) answer.mutate({ occurrenceId: event.occurrenceId, option: i });
            }}
          >
            {option} · {event.counts[i] ?? 0}
          </Button>
        ))}
      </div>
      {answer.isError && !saidAbove && <Alert text={portalErrorText(answer.error, t)} />}
    </div>
  );
}
