import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ImagePlus } from 'lucide-react';
import type { PortalForum, PortalWritingDraft } from '@api/portal';
import { useForum } from '@portal/api/forums';
import { useCreatePost } from '@portal/api/forumWrite';
import { useWritingDraft } from '@portal/api/writing';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { PageError } from '@portal/layout/PageError';
import Markdown from '@portal/lib/MarkdownText';
import { portalErrorText } from '@portal/lib/errors';
import { forumPath, postPath } from '@portal/lib/forums';
import {
  MAX_POST_TITLE,
  choosableTags,
  clearPostDraft,
  draftText,
  messageCount,
  postReady,
  postTextLimit,
  readPostDraft,
  savePostDraft,
  validTags,
} from '@portal/lib/postDraft';
import { homePath } from '@portal/lib/present';
import { usePortal } from '@portal/lib/session';
import { ApiError } from '@shared/api/client';
import Button from '@shared/ui/Button';
import Input from '@shared/ui/Input';
import { Skeleton } from '@shared/ui/Skeleton';
import { MAX_IMAGES, PickedImages, useImageUploads } from '../chat/useImageUploads';
import { useMentionBox } from '../chat/useMentionBox';
import { TagChooser } from './ForumFilters';
import { ForumHeader } from './ForumHeader';
import { HelpMeWrite } from './HelpMeWrite';

/** The guidelines name no one: a mention in them shows as unknown, never an id. */
const NO_NAMES = { users: {}, roles: {}, channels: {} };

/** A new post of a forum, full screen; the way back is the forum. Who cannot create posts there goes back to it. */
export default function NewPostPage() {
  const { forumId = '' } = useParams();
  const me = usePortal();
  if (me.member?.status !== 'approved') return <Navigate to="/" replace />;
  if (!me.modules.chat) return <Navigate to={homePath(me)} replace />;
  return <NewPost key={forumId} forumId={forumId} />;
}

function NewPost({ forumId }: { forumId: string }) {
  const t = useT();
  const forum = useForum(forumId);
  const status = forum.error instanceof ApiError ? forum.error.status : 0;
  if (status === 400 || status === 403 || status === 404)
    return <Navigate to="/chat" replace state={{ gone: true }} />;
  if (!forum.data) {
    return (
      <div className="mx-auto flex min-h-dvh max-w-lg flex-col bg-surface-page">
        <ForumHeader
          title={t('forums.newPost')}
          backTo={forumPath(forumId)}
          backLabel={t('forums.backToForum')}
        />
        <main className="flex-1 p-4">
          {forum.isError ? (
            <PageError error={forum.error} retry={() => void forum.refetch()} />
          ) : (
            <Skeleton className="h-40 w-full" />
          )}
        </main>
      </div>
    );
  }
  if (!forum.data.can.createPost) return <Navigate to={forumPath(forumId)} replace />;
  return <PostForm forum={forum.data} />;
}

function PostForm({ forum }: { forum: PortalForum }) {
  const t = useT();
  const navigate = useNavigate();
  const create = useCreatePost(forum.id);
  const [saved] = useState(() => readPostDraft(forum.id));
  const [title, setTitle] = useState(saved.title);
  const [pressed, setTags] = useState<string[]>(saved.tags);
  const [error, setError] = useState<string | null>(null);
  const box = useMentionBox(forum.id, true, saved.text, saved.mentions);
  const images = useImageUploads(forum.id, setError);
  const filePicker = useRef<HTMLInputElement>(null);
  const textId = useId();
  const me = usePortal();
  const [questions, setQuestions] = useState<string[]>([]);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const linked = useWritingDraft(params.get('draft'));
  const questionsId = useId();
  const linkedFor = useRef<string | null>(null);
  const draftParam = params.get('draft');

  /** A draft of the assistant fills the form: title, tags the person may choose, text; the questions above. */
  function applyDraft(draft: PortalWritingDraft, text: string) {
    setTitle(draft.title ?? '');
    setTags(validTags(forum, draft.tagIds));
    box.load({ text: draftText(draft.messages), chosen: [] });
    setQuestions(draft.questions);
    setDraftId(draft.id);
    setError(null);
    setNotice(text);
  }

  // The effect below reads the latest `applyDraft`, which is new on every render.
  const apply = useRef(applyDraft);
  useEffect(() => {
    apply.current = applyDraft;
  });

  // A link of /draft (?draft=<id>): its draft fills the form once, then the link leaves the address. The form takes
  // the response of the server once, so the state is set from the effect.
  /* oxlint-disable react/set-state-in-effect */
  useEffect(() => {
    if (draftParam === null || linkedFor.current === draftParam) return;
    if (!linked.data && !linked.error) return;
    if (linked.data && linked.data.id !== draftParam) return;
    linkedFor.current = draftParam;
    if (linked.data) {
      if (linked.data.kind === 'create' && linked.data.forumId === forum.id) {
        apply.current(linked.data, t('writing.fromDiscord'));
      } else setError(t('writing.otherForum'));
    } else setError(portalErrorText(linked.error, t));
    setParams({}, { replace: true });
  }, [draftParam, linked.data, linked.error, forum.id, t, setParams]);
  /* oxlint-enable react/set-state-in-effect */
  const limit = postTextLimit(forum);
  const count = messageCount(box.content);
  // A tag the forum no longer offers to this person is not shown, so it cannot count or be sent.
  const tags = useMemo(() => validTags(forum, pressed), [forum, pressed]);
  const draft = { title, tags, text: box.content, mentions: box.chosen };
  const ready = postReady(draft, forum, { ready: images.ready.length, uploading: images.uploading });

  // The draft stays in this browser, for this forum, until the post is made or discarded.
  useEffect(() => {
    if (title === '' && tags.length === 0 && box.text === '') clearPostDraft(forum.id);
    else savePostDraft(forum.id, { title, tags, text: box.text, mentions: box.chosen });
  }, [forum.id, title, tags, box.text, box.chosen]);

  function discard() {
    clearPostDraft(forum.id);
    setTitle('');
    setTags([]);
    box.load({ text: '', chosen: [] });
    for (const image of images.images) images.remove(image);
    setQuestions([]);
    setDraftId(null);
    setNotice(null);
    setError(null);
  }

  function submit() {
    if (!ready || create.isPending) return;
    setError(null);
    create.mutate(
      {
        title: title.trim(),
        tags,
        content: box.content,
        ...(draftId !== null && { draftId }),
        ...(images.ready.length > 0 && { uploadIds: images.ready.map((i) => i.uploadId!) }),
      },
      {
        onSuccess: (made) => {
          clearPostDraft(forum.id);
          images.clear();
          navigate(postPath(forum.id, made.postId), {
            replace: true,
            ...(made.tagsApplied && !made.incomplete
              ? {}
              : {
                  state: {
                    ...(made.tagsApplied ? {} : { tagsNotApplied: true }),
                    ...(made.incomplete ? { incomplete: true } : {}),
                  },
                }),
          });
        },
        onError: (err) => setError(portalErrorText(err, t)),
      },
    );
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-lg flex-col bg-surface-page">
      <ForumHeader
        title={t('forums.newPost')}
        backTo={forumPath(forum.id)}
        backLabel={t('forums.backToForum')}
      />
      <main className="flex-1 space-y-4 p-4">
        <p className="text-sm text-ink-muted">
          # <bdi>{forum.name}</bdi>
        </p>
        {forum.guidelines !== null && (
          <details className="card p-3 text-sm" open>
            <summary className="min-h-11 cursor-pointer py-2 font-semibold text-ink">
              {t('forums.guidelines')}
            </summary>
            <div className="mt-2 break-words text-ink">
              <Markdown content={forum.guidelines} names={NO_NAMES} />
            </div>
          </details>
        )}
        {me.modules.writing && (
          <HelpMeWrite
            forum={forum}
            title={title.trim()}
            onDraft={(draft) => applyDraft(draft, t('writing.filled'))}
          />
        )}
        <p role="status" className={notice !== null ? 'text-sm text-ink' : undefined}>
          {notice ?? ''}
        </p>
        {questions.length > 0 && (
          <section aria-labelledby={questionsId} className="card p-3">
            <h2 id={questionsId} className="text-sm font-semibold text-ink">
              {t('writing.questions')}
            </h2>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-ink">
              {questions.map((q, i) => (
                <li key={i}>{q}</li>
              ))}
            </ol>
          </section>
        )}
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Input
            label={t('forums.postTitle')}
            value={title}
            maxLength={MAX_POST_TITLE}
            required
            onChange={(e) => setTitle(e.target.value)}
          />
          {choosableTags(forum).length > 0 && (
            <fieldset>
              <legend className="mb-2 text-sm font-semibold text-ink">{t('forums.tags')}</legend>
              <TagChooser tags={choosableTags(forum)} chosen={tags} onChange={setTags} />
              {forum.requireTag && <p className="mt-1 text-xs text-ink-muted">{t('forums.tagRequired')}</p>}
            </fieldset>
          )}
          <div className="relative">
            <label htmlFor={textId} className="mb-1 block text-sm font-semibold text-ink">
              {t('forums.postText')}
            </label>
            {box.picker}
            <textarea
              id={textId}
              {...box.areaProps}
              rows={10}
              className="input block w-full resize-y"
              onKeyDown={(e) => {
                box.onPickerKey(e);
              }}
            />
            <p className={`mt-1 text-xs ${box.content.length > limit ? 'text-danger' : 'text-ink-muted'}`}>
              {count > 0 && <span>{t('forums.messagesCount', { count })} </span>}
              <span>{t('chat.counter', { count: box.content.length, max: limit })}</span>
            </p>
          </div>
          {forum.can.attach && (
            <div>
              <input
                ref={filePicker}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                multiple
                className="hidden"
                onChange={(e) => {
                  images.add(e.target.files);
                  e.target.value = '';
                }}
              />
              <Button
                type="button"
                variant="outline"
                icon={ImagePlus}
                disabled={images.images.length >= MAX_IMAGES}
                onClick={() => filePicker.current?.click()}
              >
                {t('chat.addImage')}
              </Button>
              <PickedImages images={images.images} onRemove={images.remove} />
            </div>
          )}
          <Alert text={error ?? undefined} />
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={discard}>
              {t('forums.discardDraft')}
            </Button>
            <Button type="submit" className="flex-1" disabled={!ready} loading={create.isPending}>
              {t('forums.publish')}
            </Button>
          </div>
        </form>
      </main>
    </div>
  );
}
