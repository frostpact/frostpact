import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ImagePlus, Loader2, SendHorizontal, X } from 'lucide-react';
import type { ChatMessageEvent, PortalChannel, PortalMe } from '@api/portal';
import { useEditMessage, useSendMessage } from '@portal/api/chat';
import { keys } from '@portal/api/keys';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { addMessage, replaceMessage, textLimit, type ChatData } from '@portal/lib/chatModel';
import { portalErrorText } from '@portal/lib/errors';
import { MAX_IMAGES, PickedImages, useImageUploads } from './useImageUploads';
import { useMentionBox, type ChosenMentions } from './useMentionBox';

const COUNTER_FROM = 200;
const MAX_HEIGHT_PX = 160;

type Chosen = ChosenMentions;

export interface ComposerDraft {
  /** The message being edited and what to show in the box. */
  messageId: string;
  text: string;
  chosen: Chosen;
  /** The message answers another one: the limit is 1700, as on the server. */
  isReply: boolean;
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
  const [error, setError] = useState<string | null>(null);
  const box = useMentionBox(channel.id, !silenced && channel.can.write);
  const images = useImageUploads(channel.id, setError);
  const [prevEditing, setPrevEditing] = useState<ComposerDraft | null>(null);
  const [backup, setBackup] = useState<{ text: string; chosen: Chosen } | null>(null);
  const filePicker = useRef<HTMLInputElement>(null);

  // Editing takes the box; leaving it brings back what was being written.
  if (editing !== prevEditing) {
    setPrevEditing(editing);
    setError(null);
    if (editing) {
      // A second edit without cancelling the first keeps the draft from before the first.
      setBackup((b) => b ?? { text: box.text, chosen: box.chosen });
      box.load(editing);
    } else if (backup) {
      box.load(backup);
      setBackup(null);
    }
  }

  const limit = textLimit(replyTo !== null || editing?.isReply === true);
  const over = box.content.length > limit;
  const pending = send.isPending || edit.isPending;
  const canSend =
    !pending &&
    !images.uploading &&
    !over &&
    (box.content !== '' || (editing === null && images.ready.length > 0));

  const { area } = box;
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    // setProperty, not `el.style.height =`: the lint rule rejects writing to a ref returned by a hook.
    el.style.setProperty('height', 'auto');
    el.style.setProperty('height', `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`);
  }, [box.text, area]);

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
        { id: editing.messageId, content: box.content },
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
        content: box.content,
        ...(replyTo !== null && { replyToId: replyTo.id }),
        ...(images.ready.length > 0 && { uploadIds: images.ready.map((i) => i.uploadId!) }),
      },
      {
        onSuccess: (event) => {
          into(event);
          images.clear();
          box.load({ text: '', chosen: [] });
          onCancelReply();
          onSent();
        },
        onError: fail,
      },
    );
  }

  return (
    <div className="border-t border-line bg-surface" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      {box.picker}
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
      <PickedImages images={images.images} onRemove={images.remove} />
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
            <button
              type="button"
              aria-label={t('chat.addImage')}
              disabled={images.images.length >= MAX_IMAGES}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-ink-muted disabled:opacity-40"
              onClick={() => filePicker.current?.click()}
            >
              <ImagePlus size={22} aria-hidden="true" />
            </button>
          </>
        )}
        <div className="min-w-0 flex-1">
          <textarea
            {...box.areaProps}
            rows={1}
            aria-label={label ?? t('chat.composer', { channel: channel.name })}
            placeholder={label ?? t('chat.composer', { channel: channel.name })}
            className="block w-full resize-none rounded-2xl border border-line bg-surface-page px-3 py-2 text-base leading-6 outline-none focus:border-primary"
            style={{ maxHeight: MAX_HEIGHT_PX }}
            onKeyDown={(e) => {
              if (box.onPickerKey(e)) return;
              if (e.key !== 'Enter') return;
              if (e.ctrlKey || e.metaKey || (enterSends && !e.shiftKey)) {
                e.preventDefault();
                submit();
              }
            }}
          />
          {limit - box.content.length < COUNTER_FROM && (
            <p className={`px-2 text-right text-xs ${over ? 'text-danger' : 'text-ink-muted'}`}>
              {t('chat.counter', { count: box.content.length, max: limit })}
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
