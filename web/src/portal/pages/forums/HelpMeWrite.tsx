import { useId, useRef, useState } from 'react';
import { ImagePlus, Sparkles } from 'lucide-react';
import type { PortalForum, PortalLanguage, PortalWritingDraft } from '@api/portal';
import { useWriteDraft } from '@portal/api/writing';
import { LANGUAGES, useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { MAX_WRITING_IMAGES, MAX_WRITING_IMAGE_BYTES, MAX_WRITING_NOTES } from '@portal/lib/postDraft';
import Button from '@shared/ui/Button';
import { PickedImages, useImageUploads } from '../chat/useImageUploads';

/**
 * Help me write: notes, screenshots, the language and the title already in the form (`title`, trimmed) go to the
 * assistant, and its draft fills the form of the page (`onDraft`). Closed by default; the post is still written and
 * published by the person.
 */
export function HelpMeWrite({
  forum,
  title,
  onDraft,
}: {
  forum: PortalForum;
  title: string;
  onDraft: (draft: PortalWritingDraft) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [language, setLanguage] = useState<PortalLanguage>('en');
  const [error, setError] = useState<string | null>(null);
  const write = useWriteDraft();
  const shots = useImageUploads(forum.id, setError, {
    max: MAX_WRITING_IMAGES,
    maxBytes: MAX_WRITING_IMAGE_BYTES,
  });
  const picker = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const notesId = useId();
  const languageId = useId();

  function submit() {
    if (notes.trim() === '' || shots.uploading || write.isPending) return;
    setError(null);
    write.mutate(
      {
        kind: 'create',
        forumId: forum.id,
        notes: notes.trim(),
        language,
        ...(title !== '' && { title }),
        ...(shots.ready.length > 0 && { uploadIds: shots.ready.map((i) => i.uploadId!) }),
      },
      {
        onSuccess: (draft) => {
          onDraft(draft);
          setOpen(false);
          // The panel hides with the focus in it: the focus goes back to the button that opened it.
          requestAnimationFrame(() => toggle.current?.focus());
        },
        onError: (err) => setError(portalErrorText(err, t)),
      },
    );
  }

  return (
    <section className="card p-3">
      <Button
        ref={toggle}
        type="button"
        variant="outline"
        icon={Sparkles}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
      >
        {t('writing.helpMeWrite')}
      </Button>
      <div id={panelId} hidden={!open} className="mt-3 space-y-3">
        <p className="text-sm text-ink-muted">{t('writing.panelHint')}</p>
        <div>
          <label htmlFor={notesId} className="mb-1 block text-sm font-semibold text-ink">
            {t('writing.notes')}
          </label>
          <textarea
            id={notesId}
            rows={6}
            maxLength={MAX_WRITING_NOTES}
            className="input block w-full resize-y"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          <p className="mt-1 text-xs text-ink-muted">
            {t('chat.counter', { count: notes.length, max: MAX_WRITING_NOTES })}
          </p>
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
          {t('writing.write')}
        </Button>
      </div>
    </section>
  );
}
