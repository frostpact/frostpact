import { useState } from 'react';
import type { PortalForum, PortalForumPost } from '@api/portal';
import { useSetMuted } from '@portal/api/chat';
import { useChangePost, useSetFollowed } from '@portal/api/forumWrite';
import { useT } from '@portal/i18n';
import { portalErrorText } from '@portal/lib/errors';
import { reportRefusal } from '@portal/lib/forums';
import { plainText } from '@portal/lib/tickets';
import { BottomSheet } from '../chat/MessageMenu';
import { DeletePostSheet } from './PostMenu';

const ROW =
  'flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-base hover:bg-surface-muted';

/** The bell of a forum: follow its new posts, and mute it. */
export function ForumNotifications({
  forum,
  onClose,
  onError,
}: {
  forum: PortalForum;
  onClose: () => void;
  onError: (text: string) => void;
}) {
  const t = useT();
  const follow = useSetFollowed(forum.id, forum.id);
  const mute = useSetMuted(forum.id);
  const report = (promise: Promise<unknown>) =>
    reportRefusal(promise, (err) => onError(portalErrorText(err, t)));
  return (
    <BottomSheet title={forum.name} onClose={onClose}>
      <button
        type="button"
        className={ROW}
        onClick={() => {
          onClose();
          report(follow.mutateAsync(!forum.followed));
        }}
      >
        {forum.followed ? t('forums.unfollowPosts') : t('forums.followPosts')}
      </button>
      <button
        type="button"
        className={ROW}
        onClick={() => {
          onClose();
          report(mute.mutateAsync(!forum.muted));
        }}
      >
        {forum.muted ? t('forums.unmute') : t('forums.mute')}
      </button>
    </BottomSheet>
  );
}

/** The actions on a post from the list of its forum, for a moderator: pin or unpin, and delete. */
export function RowActions({
  forumId,
  post,
  onClose,
  onError,
}: {
  forumId: string;
  post: PortalForumPost;
  onClose: () => void;
  onError: (text: string) => void;
}) {
  const t = useT();
  const [confirm, setConfirm] = useState(false);
  const change = useChangePost(forumId, post.id);
  if (confirm) {
    return (
      <DeletePostSheet
        forumId={forumId}
        post={post}
        onClose={onClose}
        onDeleted={() => {}}
        onError={onError}
      />
    );
  }
  return (
    <BottomSheet title={plainText(post.title)} onClose={onClose}>
      <button
        type="button"
        className={ROW}
        onClick={() => {
          onClose();
          reportRefusal(change.mutateAsync({ pinned: !post.pinned }), (err) =>
            onError(portalErrorText(err, t)),
          );
        }}
      >
        {post.pinned ? t('forums.unpin') : t('forums.pin')}
      </button>
      <button type="button" className={`${ROW} text-danger`} onClick={() => setConfirm(true)}>
        {t('forums.deletePost')}
      </button>
    </BottomSheet>
  );
}
