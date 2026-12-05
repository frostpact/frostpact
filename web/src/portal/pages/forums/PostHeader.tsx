import type { ReactNode } from 'react';
import type { PortalForumPost } from '@api/portal';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { plainText } from '@portal/lib/tickets';
import Button from '@shared/ui/Button';
import { PostMarks } from './PostList';

/**
 * Above the messages of a post: its forum, its marks and tags and, when its older messages did not load (an archived
 * post opened while Discord did not answer), a Retry.
 */
export function PostHeader({
  post,
  forumName,
  historyFailed,
  retrying,
  onRetry,
  note,
  alert,
  actions,
}: {
  post: Pick<PortalForumPost, 'pinned' | 'locked' | 'archived' | 'tags' | 'followed' | 'muted'>;
  forumName: string | null;
  historyFailed: boolean;
  retrying: boolean;
  onRetry: () => void;
  note?: string;
  /** A refusal of an action, announced as an error. */
  alert?: string;
  actions?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="space-y-2 bg-surface px-4 py-3 text-sm">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 space-y-2">
          {forumName !== null && (
            <p className="text-ink-muted">
              # <bdi>{plainText(forumName)}</bdi>
            </p>
          )}
          <PostMarks post={post} />
        </div>
        {actions}
      </div>
      <Alert text={alert} />
      {note !== undefined && (
        <p role="status" className="text-ink-muted">
          {note}
        </p>
      )}
      {historyFailed && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-ink-muted">
          <span>{t('forums.historyFailed')}</span>
          <Button variant="outline" size="sm" className="min-h-11" loading={retrying} onClick={onRetry}>
            {t('chat.retry')}
          </Button>
        </div>
      )}
    </div>
  );
}
