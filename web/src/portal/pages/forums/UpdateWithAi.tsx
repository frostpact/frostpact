import { useEffect, useId, useRef, useState } from 'react';
import { ImagePlus, Images } from 'lucide-react';
import type { PortalForum, PortalForumPost, PortalLanguage, PortalWritingDraft } from '@api/portal';
import { useSaveUpdate, useWriteDraft } from '@portal/api/writing';
import { LANGUAGES, useT, type MessageKey } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { messageChanges, type MessageChange } from '@portal/lib/diff';
import { portalErrorText } from '@portal/lib/errors';
import { MAX_WRITING_IMAGES, MAX_WRITING_IMAGE_BYTES, MAX_WRITING_NOTES } from '@portal/lib/postDraft';
import { plainText } from '@portal/lib/tickets';
import Button from '@shared/ui/Button';
import { BottomSheet } from '../chat/MessageMenu';
import { PickedImages, useImageUploads } from '../chat/useImageUploads';

/** Update with AI: the notes go to the assistant, the differences come back, Save writes them or Copy takes them. */
export function UpdateWithAiSheet({
  forum,
  post,
  onClose,
}: {
  forum: PortalForum;
  post: PortalForumPost;
  onClose: () => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState<PortalWritingDraft | null>(null);
  return (
    <BottomSheet title={`${t('writing.updateWithAi')} · ${plainText(post.title)}`} onClose={onClose}>
      {draft === null ? (
        <UpdateForm forum={forum} post={post} onDraft={setDraft} />
      ) : (
        <UpdateResult forumId={forum.id} postId={post.id} draft={draft} onClose={onClose} />
      )}
    </BottomSheet>
  );
}

function UpdateForm({
  forum,
  post,
  onDraft,
}: {
  forum: PortalForum;
  post: PortalForumPost;
  onDraft: (draft: PortalWritingDraft) => void;
}) {
  const t = useT();
  const [notes, setNotes] = useState('');
  const [language, setLanguage] = useState<PortalLanguage>('en');
  const [error, setError] = useState<string | null>(null);
  const write = useWriteDraft();
  const shots = useImageUploads(forum.id, setError, {
    max: MAX_WRITING_IMAGES,
    maxBytes: MAX_WRITING_IMAGE_BYTES,
  });
  const picker = useRef<HTMLInputElement>(null);
  const notesId = useId();
  const languageId = useId();

  function submit() {
    if (notes.trim() === '' || shots.uploading || write.isPending) return;
    setError(null);
    write.mutate(
      {
        kind: 'update',
        forumId: forum.id,
        postId: post.id,
        notes: notes.trim(),
        language,
        ...(shots.ready.length > 0 && { uploadIds: shots.ready.map((i) => i.uploadId!) }),
      },
      { onSuccess: onDraft, onError: (err) => setError(portalErrorText(err, t)) },
    );
  }

  return (
    <div className="space-y-3 p-4">
      <p className="text-sm text-ink-muted">{t('writing.updateHint')}</p>
      <div>
        <label htmlFor={notesId} className="mb-1 block text-sm font-semibold text-ink">
          {t('writing.notes')}
        </label>
        <textarea
          id={notesId}
          rows={5}
          maxLength={MAX_WRITING_NOTES}
          className="input block w-full resize-y"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </div>
      {forum.can.attach && (
        <div>
          <input
            ref={picker}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            multiple
            className="hidden"
            onChange={(e) => {
              shots.add(e.target.files);
              e.target.value = '';
            }}
          />
          <Button
            type="button"
            variant="outline"
            icon={ImagePlus}
            disabled={shots.images.length >= MAX_WRITING_IMAGES}
            onClick={() => picker.current?.click()}
          >
            {t('writing.screenshots')}
          </Button>
          <PickedImages images={shots.images} onRemove={shots.remove} />
        </div>
      )}
      <div>
        <label htmlFor={languageId} className="mb-1 block text-sm font-semibold text-ink">
          {t('writing.language')}
        </label>
        <select
          id={languageId}
          className="input block w-full"
          value={language}
          onChange={(e) => setLanguage(e.target.value as PortalLanguage)}
        >
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code} lang={l.code}>
              {l.name}
            </option>
          ))}
        </select>
      </div>
      <Alert text={error ?? undefined} />
      <p role="status" className={write.isPending ? 'text-sm text-ink-muted' : undefined}>
        {write.isPending ? t('writing.working') : ''}
      </p>
      <Button
        type="button"
        className="w-full"
        loading={write.isPending}
        disabled={notes.trim() === '' || shots.uploading}
        onClick={submit}
      >
        {t('writing.writeUpdate')}
      </Button>
    </div>
  );
}

const STATUS: Record<MessageChange['kind'], MessageKey> = {
  same: 'writing.unchanged',
  changed: 'writing.changed',
  added: 'writing.added',
  removed: 'writing.removed',
};

export function UpdateResult({
  forumId,
  postId,
  draft,
  onClose,
}: {
  forumId: string;
  postId: string;
  draft: PortalWritingDraft;
  onClose: () => void;
}) {
  const t = useT();
  const save = useSaveUpdate(forumId, postId);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const changes = messageChanges(draft.current ?? [], draft.messages);
  const nothing = changes.every((c) => c.kind === 'same');
  const top = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  // The form is gone with the focus in it: the result takes it.
  useEffect(() => {
    const frame = requestAnimationFrame(() => top.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  function saved(incomplete: boolean | undefined) {
    setDone(t(incomplete ? 'writing.savedIncomplete' : 'writing.saved'));
    // The Save button is gone with the focus in it: Close takes it.
    requestAnimationFrame(() => closeButton.current?.focus());
  }

  const [live, setLive] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const announcement = done ?? live;
  const frame = useRef(0);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      cancelAnimationFrame(frame.current);
    },
    [],
  );

  function copy(n: number) {
    setError(null);
    const text = draft.messages[n] ?? '';
    const write = navigator.clipboard?.writeText(text);
    if (!write) return setError(t('error.generic'));
    write
      .then(() => {
        setCopied(n);
        // Cleared first, then set: a second copy is announced again.
        setLive('');
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() =>
          setLive(`${t('writing.message', { n: n + 1 })}: ${t('writing.copied')}`),
        );
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          setCopied(null);
          setLive('');
        }, 3000);
      })
      .catch(() => setError(t('error.generic')));
  }

  return (
    <div
      ref={top}
      role="group"
      tabIndex={-1}
      aria-label={t('writing.updateWithAi')}
      className="space-y-4 p-4 outline-none"
    >
      {draft.changes.length > 0 && (
        <section>
          <h3 className="text-sm font-semibold text-ink">{t('writing.changes')}</h3>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-ink">
            {draft.changes.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </section>
      )}
      {draft.questions.length > 0 && (
        <section>
          <h3 className="text-sm font-semibold text-ink">{t('writing.questions')}</h3>
          <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm text-ink">
            {draft.questions.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ol>
        </section>
      )}
      {nothing ? (
        <p className="text-sm text-ink">{t('writing.noChanges')}</p>
      ) : (
        changes.map((change, n) => (
          <section key={n} className="card p-3">
            <h3 className="flex items-center justify-between gap-2 text-sm font-semibold text-ink">
              <span>{t('writing.message', { n: n + 1 })}</span>
              <span className="text-xs font-normal text-ink-muted">{t(STATUS[change.kind])}</span>
            </h3>
            {draft.currentFiles?.[n] === true && (
              <p className="mt-1 flex items-center gap-1 text-xs text-ink-muted">
                <Images className="size-3.5" aria-hidden="true" />
                {t('writing.hasFiles')}
              </p>
            )}
            <MessageDiff change={change} />
            {!draft.saveable && change.kind !== 'removed' && (
              <Button type="button" variant="outline" className="mt-2" onClick={() => copy(n)}>
                {copied === n ? t('writing.copied') : t('writing.copy', { n: n + 1 })}
              </Button>
            )}
          </section>
        ))
      )}
      {!draft.saveable && !nothing && <p className="text-sm text-ink-muted">{t('writing.copyHint')}</p>}
      <Alert text={error ?? undefined} />
      <p role="status" className={announcement ? 'text-sm text-ink' : undefined}>
        {announcement}
      </p>
      {draft.saveable && !nothing && done === null && (
        <Button
          type="button"
          className="w-full"
          loading={save.isPending}
          onClick={() => {
            setError(null);
            save.mutate(draft.id, {
              onSuccess: (r) => saved(r.incomplete),
              onError: (err) => setError(portalErrorText(err, t)),
            });
          }}
        >
          {t('writing.save')}
        </Button>
      )}
      {done !== null && (
        <Button ref={closeButton} type="button" variant="outline" className="w-full" onClick={onClose}>
          {t('common.close')}
        </Button>
      )}
    </div>
  );
}

/** A message before and after: the removed words struck through, the added ones underlined, each named for screen readers. */
function MessageDiff({ change }: { change: MessageChange }) {
  const t = useT();
  const box = 'mt-2 whitespace-pre-wrap break-words text-sm text-ink';
  const added = (text: string, key?: number) => (
    <ins key={key} className="bg-success/10 underline decoration-2">
      <span className="sr-only">{t('writing.insertedText')} </span>
      {text}
    </ins>
  );
  const removed = (text: string, key?: number) => (
    <del key={key} className="bg-danger/10 line-through">
      <span className="sr-only">{t('writing.deletedText')} </span>
      {text}
    </del>
  );
  switch (change.kind) {
    case 'same':
      return (
        <details className="mt-2 text-sm">
          <summary className="min-h-11 cursor-pointer py-2 text-ink-muted">{t('writing.unchanged')}</summary>
          <p className={box}>{change.text}</p>
        </details>
      );
    case 'added':
      return <p className={box}>{added(change.text)}</p>;
    case 'removed':
      return <p className={box}>{removed(change.text)}</p>;
    case 'changed':
      return (
        <p className={box}>
          {change.parts.map((p, i) =>
            p.kind === 'same' ? (
              <span key={i}>{p.text}</span>
            ) : p.kind === 'added' ? (
              added(p.text, i)
            ) : (
              removed(p.text, i)
            ),
          )}
        </p>
      );
  }
}
