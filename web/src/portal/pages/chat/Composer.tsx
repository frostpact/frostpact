import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ImagePlus, Loader2, SendHorizontal, X } from 'lucide-react';
import type { ChatMessageEvent, PortalChannel, PortalMe, PortalMentionCandidate } from '@api/portal';
import { uploadImage, useEditMessage, useMentions, useSendMessage } from '@portal/api/chat';
import { keys } from '@portal/api/keys';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import {
  addMessage,
  replaceMessage,
  serializeMentions,
  textLimit,
  type ChatData,
} from '@portal/lib/chatModel';
import { portalErrorText } from '@portal/lib/errors';
import { applyMention, keepClosed, mentionQuery } from '@portal/lib/chatView';
import MentionPicker, { optionId, useSettled } from './MentionPicker';

const MAX_IMAGES = 4;
const MAX_BYTES = 8 * 1024 * 1024;
const COUNTER_FROM = 200;
const MAX_HEIGHT_PX = 160;

type Chosen = { label: string; token: string }[];

export interface ComposerDraft {
  /** The message being edited and what to show in the box. */
  messageId: string;
  text: string;
  chosen: Chosen;
  /** The message answers another one: the limit is 1700, as on the server. */
  isReply: boolean;
}

interface Image {
  key: number;
  name: string;
  previewUrl: string;
  uploadId: string | null;
  controller: AbortController;
}

/**
 * The box to write: text that grows to 6 lines, `@` that opens the people of the channel, up to 4 images that upload as
 * soon as they are chosen, a bar for the message answered or edited. A failed send or upload keeps what was written.
 */
export default function Composer({
  channel,
  me,
  silenced,
  replyTo,
  editing,
  onCancelReply,
  onCancelEdit,
  onSent,
  label,
}: {
  /** The label and the placeholder of the box; the default is "Message #channel". */
  label?: string;
  channel: PortalChannel;
  me: PortalMe;
  /** A silence of the portal or a timeout of Discord is on: `me.silencedUntil` says until when. */
  silenced: boolean;
  replyTo: { id: string; name: string } | null;
  editing: ComposerDraft | null;
  onCancelReply: () => void;
  onCancelEdit: () => void;
  onSent: () => void;
}) {
  const t = useT();
  const client = useQueryClient();
  const send = useSendMessage(channel.id);
  const edit = useEditMessage(channel.id);
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState<Chosen>([]);
  const [images, setImages] = useState<Image[]>([]);
  const [caret, setCaret] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [prevEditing, setPrevEditing] = useState<ComposerDraft | null>(null);
  const [backup, setBackup] = useState<{ text: string; chosen: Chosen } | null>(null);
  const [active, setActive] = useState(0);
  // The `@` the person closed with Escape stays closed until they type another one.
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const listId = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const counter = useRef(0);
  const live = useRef<Image[]>([]);
  useEffect(() => {
    live.current = images;
  });

  // Editing takes the box; leaving it brings back what was being written.
  if (editing !== prevEditing) {
    setPrevEditing(editing);
    setError(null);
    if (editing) {
      // A second edit without cancelling the first keeps the draft from before the first.
      setBackup((b) => b ?? { text, chosen });
      setText(editing.text);
      setChosen(editing.chosen);
    } else if (backup) {
      setText(backup.text);
      setChosen(backup.chosen);
      setBackup(null);
    }
  }

  // Previews are object URLs: let them go when the box goes, and stop uploads still running.
  useEffect(
    () => () => {
      for (const image of live.current) {
        image.controller.abort();
        URL.revokeObjectURL(image.previewUrl);
      }
    },
    [],
  );

  const limit = textLimit(replyTo !== null || editing?.isReply === true);
  const content = useMemo(() => serializeMentions(text.trim(), chosen), [text, chosen]);
  const uploading = images.some((i) => i.uploadId === null);
  const ready = images.filter((i) => i.uploadId !== null);
  const over = content.length > limit;
  const pending = send.isPending || edit.isPending;
  const canSend =
    !pending && !uploading && !over && (content !== '' || (editing === null && ready.length > 0));

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [text]);

  const mention = mentionQuery(text, caret);
  const pickerOpen = mention !== null && mention.start !== closedAt && !silenced && channel.can.write;
  const settled = useSettled(mention?.query ?? '');
  const found = useMentions(channel.id, settled, pickerOpen);
  const people = pickerOpen ? (found.data ?? []) : [];
  const current = Math.min(active, Math.max(people.length - 1, 0));
  // A pointer with a mouse sends with Enter (Shift+Enter is a new line); a finger has Enter for the new line.
  const enterSends = typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches;

  if (silenced) {
    return (
      <p role="status" className="border-t border-line bg-surface px-4 py-3 text-sm text-ink-muted">
        {t('chat.silenced', { time: me.silencedUntil ?? '' })}
      </p>
    );
  }
  if (!channel.can.write) {
    return (
      <p role="status" className="border-t border-line bg-surface px-4 py-3 text-sm text-ink-muted">
        {t('chat.readOnly')}
      </p>
    );
  }

  function removeImage(image: Image) {
    image.controller.abort();
    URL.revokeObjectURL(image.previewUrl);
    setImages((all) => all.filter((i) => i.key !== image.key));
  }

  function addFiles(files: FileList | null) {
    if (!files) return;
    setError(null);
    let room = MAX_IMAGES - images.length;
    const all = Array.from(files);
    if (all.length > room) setError(t('chat.tooManyImages', { max: MAX_IMAGES }));
    for (const file of all) {
      if (room <= 0) break;
      if (file.size > MAX_BYTES) {
        setError(t('upload.tooBig', { max: 8 }));
        continue;
      }
      room--;
      const image: Image = {
        key: counter.current++,
        name: file.name,
        previewUrl: URL.createObjectURL(file),
        uploadId: null,
        controller: new AbortController(),
      };
      setImages((all) => [...all, image]);
      uploadImage(channel.id, file, image.controller.signal).then(
        (upload) =>
          setImages((all) => all.map((i) => (i.key === image.key ? { ...i, uploadId: upload.id } : i))),
        (err: unknown) => {
          if (image.controller.signal.aborted) return;
          // The text stays; only this image goes.
          URL.revokeObjectURL(image.previewUrl);
          setImages((all) => all.filter((i) => i.key !== image.key));
          setError(portalErrorText(err, t));
        },
      );
    }
  }

  function pick(person: PortalMentionCandidate) {
    if (!mention) return;
    setActive(0);
    const next = applyMention(text, mention.start, caret, person.name);
    setText(next.text);
    setCaret(next.caret);
    setChosen((all) => [...all, { label: person.name, token: person.token }]);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  function submit() {
    if (!canSend) return;
    setError(null);
    const into = (event: ChatMessageEvent) => {
      const update = editing ? replaceMessage : addMessage;
      client.setQueryData(keys.messages(channel.id), (old: ChatData | undefined) =>
        update(old, event, me.identityId),
      );
    };
    const fail = (err: unknown) => setError(portalErrorText(err, t));
    if (editing) {
      edit.mutate(
        { id: editing.messageId, content },
        {
          onSuccess: (event) => {
            into(event);
            onCancelEdit();
          },
          onError: fail,
        },
      );
      return;
    }
    send.mutate(
      {
        content,
        ...(replyTo !== null && { replyToId: replyTo.id }),
        ...(ready.length > 0 && { uploadIds: ready.map((i) => i.uploadId!) }),
      },
      {
        onSuccess: (event) => {
          into(event);
          for (const image of live.current) URL.revokeObjectURL(image.previewUrl);
          setText('');
          setChosen([]);
          setImages([]);
          setCaret(0);
          onCancelReply();
          onSent();
        },
        onError: fail,
      },
    );
  }

  return (
    <div className="border-t border-line bg-surface" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      {pickerOpen && (
        <MentionPicker
          id={listId}
          people={people}
          loading={found.isPending}
          active={current}
          onActive={setActive}
          onPick={pick}
        />
      )}
      {replyTo && !editing && (
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-1 text-xs text-ink-muted">
          <span className="truncate">{t('chat.replyingTo', { name: replyTo.name })}</span>
          <button type="button" aria-label={t('chat.cancel')} className="p-1" onClick={onCancelReply}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      {editing && (
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-1 text-xs text-ink-muted">
          <span>{t('chat.editing')}</span>
          <button type="button" aria-label={t('chat.cancel')} className="p-1" onClick={onCancelEdit}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      {images.length > 0 && (
        <ul className="flex gap-2 overflow-x-auto px-4 pt-2">
          {images.map((image) => (
            <li key={image.key} className="relative h-16 w-16 shrink-0">
              <img src={image.previewUrl} alt={image.name} className="h-16 w-16 rounded-lg object-cover" />
              {image.uploadId === null && (
                <span
                  role="status"
                  aria-label={t('chat.uploading')}
                  className="absolute inset-0 grid place-items-center rounded-lg bg-black/40"
                >
                  <Loader2 size={20} className="animate-spin text-white" aria-hidden="true" />
                </span>
              )}
              <button
                type="button"
                aria-label={`${t('chat.removeImage')}: ${image.name}`}
                className="absolute -top-1 -right-1 rounded-full bg-ink p-0.5 text-white"
                onClick={() => removeImage(image)}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Alert text={error ?? undefined} className="mx-4 mt-2" />
      <form
        className="flex items-end gap-2 px-3 py-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {channel.can.attach && !editing && (
          <>
            <input
              ref={picker}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              className="hidden"
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              aria-label={t('chat.addImage')}
              disabled={images.length >= MAX_IMAGES}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-ink-muted disabled:opacity-40"
              onClick={() => picker.current?.click()}
            >
              <ImagePlus size={22} aria-hidden="true" />
            </button>
          </>
        )}
        <div className="min-w-0 flex-1">
          <textarea
            ref={area}
            rows={1}
            value={text}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={pickerOpen}
            aria-controls={pickerOpen ? listId : undefined}
            aria-activedescendant={pickerOpen && people.length > 0 ? optionId(listId, current) : undefined}
            aria-label={label ?? t('chat.composer', { channel: channel.name })}
            placeholder={label ?? t('chat.composer', { channel: channel.name })}
            className="block w-full resize-none rounded-2xl border border-line bg-surface-page px-3 py-2 text-base leading-6 outline-none focus:border-primary"
            style={{ maxHeight: MAX_HEIGHT_PX }}
            onChange={(e) => {
              const value = e.target.value;
              const at = e.target.selectionStart;
              setText(value);
              setCaret(at);
              setActive(0);
              // The `@` closed with Escape stays closed while the same mention goes on.
              setClosedAt((closed) => keepClosed(closed, value, at));
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={(e) => {
              // An IME is choosing a character: Enter is for it.
              if (e.nativeEvent.isComposing) return;
              if (pickerOpen && people.length > 0) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  const step = e.key === 'ArrowDown' ? 1 : -1;
                  setActive((current + step + people.length) % people.length);
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  pick(people[current]!);
                  return;
                }
              }
              if (pickerOpen && e.key === 'Escape') {
                e.preventDefault();
                setClosedAt(mention?.start ?? null);
                return;
              }
              if (e.key !== 'Enter') return;
              if (e.ctrlKey || e.metaKey || (enterSends && !e.shiftKey)) {
                e.preventDefault();
                submit();
              }
            }}
          />
          {limit - content.length < COUNTER_FROM && (
            <p className={`px-2 text-right text-xs ${over ? 'text-danger' : 'text-ink-muted'}`}>
              {t('chat.counter', { count: content.length, max: limit })}
            </p>
          )}
        </div>
        <button
          type="submit"
          aria-label={t('chat.send')}
          disabled={!canSend}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-primary text-white disabled:opacity-40"
        >
          {pending ? (
            <Loader2 size={20} className="animate-spin" aria-hidden="true" />
          ) : (
            <SendHorizontal size={20} aria-hidden="true" />
          )}
        </button>
      </form>
    </div>
  );
}
