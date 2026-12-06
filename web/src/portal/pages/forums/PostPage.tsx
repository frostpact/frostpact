import { useState } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal } from 'lucide-react';
import type { PortalMe } from '@api/portal';
import { useForum, useForumPost } from '@portal/api/forums';
import { keys } from '@portal/api/keys';
import { useT } from '@portal/i18n';
import { PageError } from '@portal/layout/PageError';
import { forumPath } from '@portal/lib/forums';
import { homePath } from '@portal/lib/present';
import { usePortal } from '@portal/lib/session';
import { plainText } from '@portal/lib/tickets';
import { ApiError } from '@shared/api/client';
import Conversation, { ConversationSkeleton } from '../chat/Conversation';
import { PostHeader } from './PostHeader';
import { PostMenu } from './PostMenu';

/**
 * A post of a forum, full screen like a channel: its forum, marks and tags on top, then its conversation. Without the
 * right to answer there is no box to write in; a locked post says so in its place.
 */
export default function PostPage() {
  const { forumId = '', postId = '' } = useParams();
  const me = usePortal();
  if (me.member?.status !== 'approved') return <Navigate to="/" replace />;
  if (!me.modules.chat) return <Navigate to={homePath(me)} replace />;
  return <OnePost key={`${forumId}/${postId}`} forumId={forumId} postId={postId} me={me} />;
}

function OnePost({ forumId, postId, me }: { forumId: string; postId: string; me: PortalMe }) {
  const t = useT();
  const navigate = useNavigate();
  const client = useQueryClient();
  const query = useForumPost(forumId, postId);
  // The name of the forum: from the page of the forum when the person comes from it, read once otherwise.
  const forum = useForum(forumId);
  // Busy only while the Retry itself runs: the refetches that a read mark causes must not disable the button.
  const [retrying, setRetrying] = useState(false);
  const location = useLocation();
  const arrival = location.state as { tagsNotApplied?: boolean; incomplete?: boolean } | null;
  const notes = [
    arrival?.incomplete === true ? t('forums.incomplete') : null,
    arrival?.tagsNotApplied === true ? t('forums.tagsNotApplied') : null,
  ].filter((n): n is string => n !== null);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const back = forumPath(forumId);
  const backLabel = t('forums.backToForum');
  const status = query.error instanceof ApiError ? query.error.status : 0;
  // The same answer for a post that is not there, one of a forum this person does not see, and an address that is no id.
  if (status === 400 || status === 403 || status === 404)
    return <Navigate to="/chat" replace state={{ gone: true }} />;
  const detail = query.data;
  if (!detail) {
    if (query.isError)
      return (
        <div className="mx-auto grid h-dvh max-w-lg place-items-center p-4">
          <PageError error={query.error} retry={() => void query.refetch()} />
        </div>
      );
    return <ConversationSkeleton backTo={back} backLabel={backLabel} />;
  }
  const title = plainText(detail.post.title);
  // The server tries the older messages again; the conversation reads them once they are saved.
  const retry = () => {
    setRetrying(true);
    void query
      .refetch()
      .then(() => client.invalidateQueries({ queryKey: keys.messages(postId) }))
      .finally(() => setRetrying(false));
  };
  return (
    <>
      <Conversation
        channel={detail.place}
        me={me}
        title={title}
        label={title}
        backTo={back}
        backLabel={backLabel}
        header={
          <PostHeader
            post={detail.post}
            forumName={forum.data?.name ?? null}
            historyFailed={detail.historyFailed}
            retrying={retrying}
            onRetry={retry}
            alert={error ?? undefined}
            note={notes.length > 0 ? notes.join(' ') : undefined}
            actions={
              forum.data && (
                <button
                  type="button"
                  aria-label={t('forums.postMenu')}
                  className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-ink-muted"
                  onClick={() => {
                    setError(null);
                    setMenu(true);
                  }}
                >
                  <MoreHorizontal size={20} aria-hidden="true" />
                </button>
              )
            }
          />
        }
        closedNote={detail.post.locked ? t('forums.postLocked') : undefined}
        onGone={() => navigate('/chat', { replace: true, state: { gone: true } })}
      />
      {menu && forum.data && (
        <PostMenu
          forum={forum.data}
          detail={detail}
          onClose={() => setMenu(false)}
          onError={setError}
          onDeleted={() => navigate(forumPath(forumId), { replace: true })}
          writing={me.modules.writing}
        />
      )}
    </>
  );
}
