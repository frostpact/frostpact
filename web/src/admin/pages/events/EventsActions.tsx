/** Event actions (Edit, Pause/Resume, Skip next, Delete) shared by the list menu and the event page buttons. */
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Pause, Pencil, Play, SkipForward, Trash2 } from 'lucide-react';
import type { Verdict } from '@api/core';
import type { AllianceEvent, Occurrence } from '@api/admin';
import {
  actionFailed,
  actionFeedback,
  useDeleteEvent,
  usePauseEvent,
  useResumeEvent,
  useSkipNext,
} from '@admin/api/mutations';
import { PermissionHint } from '@admin/domain';
import { to } from '@admin/routes';
import { feedback } from '@admin/store/ui';
import { fmtDateTime } from '@shared/lib/format';
import { Button, ConfirmDialog } from '@shared/ui';

const NOTHING_TO_SKIP = 'There is no upcoming occurrence to skip.';

/**
 * The actions of one event through the event routes: the server decides (`manage`, the verdict of the event routes), the page
 * disables what it may not do with the reason. `next` is the occurrence Skip next cancels.
 */
export function useEventActions(
  event: AllianceEvent,
  manage: Verdict,
  next: Occurrence | null,
  afterDelete?: () => void,
) {
  const pause = usePauseEvent();
  const resume = useResumeEvent();
  const skip = useSkipNext();
  const remove = useDeleteEvent();
  const [confirm, setConfirm] = useState<'skip' | 'delete' | null>(null);
  const paused = event.status === 'paused';
  const skipVerdict: Verdict = !manage.ok
    ? manage
    : next
      ? { ok: true }
      : { ok: false, reason: NOTHING_TO_SKIP };
  const editHref = to('/events/:id/edit', { id: event.id });

  const toggleStatus = () => {
    const run = paused ? resume : pause;
    run.mutate(
      { id: event.id },
      {
        onSuccess: (result) =>
          actionFeedback(
            paused ? 'Event resumed' : 'Event paused',
            paused
              ? `${event.name} will be posted again.`
              : `${event.name} is not posted and sends no reminders until you resume it.`,
            result,
          ),
        onError: actionFailed,
      },
    );
  };
  const askSkip = () => {
    if (next) setConfirm('skip');
    else feedback('Nothing to skip', `${event.name} has no upcoming occurrence.`, 'info');
  };
  const askDelete = () => setConfirm('delete');

  const dialogs = (
    <>
      <ConfirmDialog
        open={confirm === 'skip'}
        onClose={() => setConfirm(null)}
        title="Skip next occurrence"
        text={
          next
            ? `${event.emoji} ${event.name} on ${fmtDateTime(next.startsAt)} will be marked Cancelled and members are told. Later occurrences are not affected.`
            : ''
        }
        confirmLabel="Skip next"
        onConfirm={() => {
          if (!next) return;
          skip.mutate(
            { id: event.id },
            {
              onSuccess: (result) =>
                actionFeedback(
                  'Occurrence cancelled',
                  `${event.name} on ${fmtDateTime(next.startsAt)} is now Cancelled.`,
                  result,
                ),
              onError: actionFailed,
            },
          );
        }}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onClose={() => setConfirm(null)}
        danger
        title="Delete event"
        text={`Delete ${event.emoji} ${event.name} with all its occurrences, answers and attendance? This cannot be undone.`}
        confirmLabel="Delete event"
        onConfirm={() =>
          remove.mutate(
            { id: event.id },
            {
              onSuccess: (result) => {
                actionFeedback('Event deleted', `${event.name} and its occurrences were removed.`, result);
                afterDelete?.();
              },
              onError: actionFailed,
            },
          )
        }
      />
    </>
  );
  return { manage, skipVerdict, paused, editHref, toggleStatus, askSkip, askDelete, dialogs };
}

/** The four actions as buttons, each behind its permission hint (disabled with the reason, never hidden). */
export function EventActionButtons({
  actions: a,
}: {
  actions: ReturnType<typeof useEventActions>;
}): ReactNode {
  return (
    <>
      <PermissionHint verdict={a.manage}>
        <Link to={a.editHref} className="btn-outline">
          <Pencil className="h-4 w-4" />
          Edit
        </Link>
      </PermissionHint>
      <PermissionHint verdict={a.manage}>
        <Button variant="outline" icon={a.paused ? Play : Pause} onClick={a.toggleStatus}>
          {a.paused ? 'Resume' : 'Pause'}
        </Button>
      </PermissionHint>
      <PermissionHint verdict={a.skipVerdict}>
        <Button variant="outline" icon={SkipForward} onClick={a.askSkip}>
          Skip next
        </Button>
      </PermissionHint>
      <PermissionHint verdict={a.manage}>
        <Button variant="danger" icon={Trash2} onClick={a.askDelete}>
          Delete event
        </Button>
      </PermissionHint>
      {a.dialogs}
    </>
  );
}
