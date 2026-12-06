import { useState } from 'react';
import type { PortalForum, PortalForumPost, PortalForumPostDetail } from '@api/portal';
import { useSetMuted } from '@portal/api/chat';
import { useChangePost, useDeletePost, useSetFollowed } from '@portal/api/forumWrite';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { POST_ACTION_LABEL, postActions, reportRefusal, tagIdsOf, type PostAction } from '@portal/lib/forums';
import { MAX_POST_TITLE, choosableTags } from '@portal/lib/postDraft';
import { plainText } from '@portal/lib/tickets';
import Button from '@shared/ui/Button';
import Input from '@shared/ui/Input';
import { BottomSheet } from '../chat/MessageMenu';
import { TagChooser } from './ForumFilters';
import { UpdateWithAiSheet } from './UpdateWithAi';

const ROW =
  'flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-base hover:bg-surface-muted';

/**
 * The menu of a post: follow and mute for everyone; edit, close and open for its author or a moderator; pin, lock and
 * delete for a moderator. `onError` gets the text of a refusal; `onDeleted` runs once the post is gone.
 */
export function PostMenu({
  forum,
  detail,
  onClose,
  onError,
  onDeleted,
  writing,
}: {
  forum: PortalForum;
  detail: PortalForumPostDetail;
  writing: boolean;
  onClose: () => void;
  onError: (text: string) => void;
  onDeleted: () => void;
}) {
  const t = useT();
  const { post, can } = detail;
  const [step, setStep] = useState<'menu' | 'edit' | 'delete' | 'writeUpdate'>('menu');
  const change = useChangePost(forum.id, post.id);
  const follow = useSetFollowed(post.id, forum.id);
  const mute = useSetMuted(post.id);
  const report = (promise: Promise<unknown>) =>
    reportRefusal(promise, (err) => onError(portalErrorText(err, t)));
  if (step === 'edit')
    return <EditPostSheet forum={forum} post={post} moderate={can.moderate} onClose={onClose} />;
  if (step === 'writeUpdate') return <UpdateWithAiSheet forum={forum} post={post} onClose={onClose} />;
  if (step === 'delete')
    return (
      <DeletePostSheet
        forumId={forum.id}
        post={post}
        onClose={onClose}
        onDeleted={onDeleted}
        onError={onError}
      />
    );

  function run(action: PostAction) {
    if (action === 'edit' || action === 'delete' || action === 'writeUpdate') return setStep(action);
    onClose();
    switch (action) {
      case 'follow':
      case 'unfollow':
        return report(follow.mutateAsync(action === 'follow'));
      case 'mute':
      case 'unmute':
        return report(mute.mutateAsync(action === 'mute'));
      case 'close':
      case 'reopen':
        return report(change.mutateAsync({ archived: action === 'close' }));
      case 'pin':
      case 'unpin':
        return report(change.mutateAsync({ pinned: action === 'pin' }));
      case 'lock':
      case 'unlock':
        return report(change.mutateAsync({ locked: action === 'lock' }));
    }
  }

  return (
    <BottomSheet title={plainText(post.title)} onClose={onClose}>
      {postActions(post, can, writing).map((action) => (
        <button
          key={action}
          type="button"
          className={`${ROW} ${action === 'delete' ? 'text-danger' : ''}`}
          onClick={() => run(action)}
        >
          {t(POST_ACTION_LABEL[action])}
        </button>
      ))}
    </BottomSheet>
  );
}

/** Title and tags of a post: the author sees the open tags (the moderated ones stay), a moderator every tag. */
export function EditPostSheet({
  forum,
  post,
  moderate,
  onClose,
}: {
  forum: PortalForum;
  post: PortalForumPost;
  moderate: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const change = useChangePost(forum.id, post.id);
  const shown = choosableTags({ tags: forum.tags, can: { ...forum.can, moderate } });
  const [title, setTitle] = useState(post.title);
  const [tags, setTags] = useState(() =>
    tagIdsOf(forum, post).filter((id) => shown.some((s) => s.id === id)),
  );
  const ok = title.trim() !== '' && title.trim().length <= MAX_POST_TITLE;
  return (
    <BottomSheet title={t('forums.edit')} onClose={onClose}>
      <form
        className="space-y-4 px-3 pb-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok) return;
          change.mutate({ title: title.trim(), tags }, { onSuccess: onClose });
        }}
      >
        <Input
          label={t('forums.postTitle')}
          value={title}
          maxLength={MAX_POST_TITLE}
          required
          onChange={(e) => setTitle(e.target.value)}
        />
        {shown.length > 0 && (
          <fieldset>
            <legend className="mb-2 text-sm font-semibold text-ink">{t('forums.tags')}</legend>
            <TagChooser tags={shown} chosen={tags} onChange={setTags} />
          </fieldset>
        )}
        <Alert text={change.isError ? portalErrorText(change.error, t) : undefined} />
        <div className="flex gap-2">
          <Button type="button" variant="outline" className="flex-1" onClick={onClose}>
            {t('chat.cancel')}
          </Button>
          <Button type="submit" className="flex-1" disabled={!ok} loading={change.isPending}>
            {t('forums.save')}
          </Button>
        </div>
      </form>
    </BottomSheet>
  );
}

/** The confirmation of a delete: it goes on Discord too, with its messages. */
export function DeletePostSheet({
  forumId,
  post,
  onClose,
  onDeleted,
  onError,
}: {
  forumId: string;
  post: Pick<PortalForumPost, 'id' | 'title'>;
  onClose: () => void;
  onDeleted: () => void;
  onError: (text: string) => void;
}) {
  const t = useT();
  const remove = useDeletePost(forumId);
  return (
    <BottomSheet title={t('forums.deletePost')} onClose={onClose}>
      <p className="px-3 py-3 text-sm text-ink">
        {t('forums.deleteConfirm', { title: plainText(post.title) })}
      </p>
      <div className="flex gap-2 px-3 pb-2">
        <button type="button" className="btn-outline flex-1" onClick={onClose}>
          {t('chat.cancel')}
        </button>
        <button
          type="button"
          className="btn-danger flex-1"
          disabled={remove.isPending}
          onClick={() =>
            remove.mutateAsync(post.id).then(
              () => {
                onClose();
                onDeleted();
              },
              (err: unknown) => {
                onClose();
                onError(portalErrorText(err, t));
              },
            )
          }
        >
          {t('chat.delete')}
        </button>
      </div>
    </BottomSheet>
  );
}
