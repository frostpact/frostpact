import { useRef, useState } from 'react';
import { Forward, Loader2, MoreHorizontal } from 'lucide-react';
import clsx from 'clsx';
import type { PortalChannel, PortalMe, PortalMessage, PortalNames, PortalTranslation } from '@api/portal';
import { useLanguage, useT, type MessageKey } from '@portal/i18n';
import { portalErrorText } from '@portal/lib/errors';
import { canDeleteMessage, canEditMessage, mentionsMe, type MessageRun } from '@portal/lib/chatModel';
import Markdown from '@portal/lib/MarkdownText';
import { isMediaUrl } from '@portal/lib/chatView';
import { useEvents } from '@portal/api/events';
import { eventFor } from '@portal/lib/events';
import EventAnswers from '../events/EventAnswers';
import Avatar from '@shared/ui/Avatar';
import Attachments from './Attachments';
import EmbedCard from './EmbedCard';
import MessageMenu from './MessageMenu';

export interface ItemActions {
  reply: (message: PortalMessage) => void;
  edit: (message: PortalMessage) => void;
  remove: (message: PortalMessage) => void;
  retry: (message: PortalMessage) => void;
  silence: (person: { id: string; name: string }) => void;
  jumpTo: (id: string) => void;
  translate: (message: PortalMessage) => Promise<PortalTranslation>;
}

type Translation =
  { state: 'loading' } | { state: 'done'; result: PortalTranslation } | { state: 'error'; error: unknown };

const HOLD_MS = 500;

/** The answers under the card of an announcement, only for an occurrence of the person's own list. */
function ChatEventAnswers({ occurrenceId }: { occurrenceId: string }) {
  const events = useEvents(true);
  const event = eventFor(events.data, occurrenceId);
  if (event === null) return null;
  return (
    <div className="mt-2">
      <EventAnswers event={event} compact />
    </div>
  );
}

/** One message: header (unless it continues a run), text, cards, files, reactions and the state of the ones we send. */
export default function MessageItem({
  run,
  names,
  me,
  channel,
  timedOut,
  actions,
}: {
  run: MessageRun;
  names: PortalNames;
  me: PortalMe;
  channel: PortalChannel;
  /** A silence of the portal or a timeout of Discord is on: nothing the person says can be sent. */
  timedOut: boolean;
  actions: ItemActions;
}) {
  const t = useT();
  const language = useLanguage();
  const { message } = run;
  const [menu, setMenu] = useState(false);
  const [translation, setTranslation] = useState<Translation | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const meId = me.identityId;
  const own = message.viaPortal && message.author.id === meId;
  const authorName = message.author.name ?? t('chat.formerMember');
  const sent = message.status === 'sent';
  const staff = me.staff.level >= 4 || me.staff.isAdmin;
  const canSilence =
    staff &&
    sent &&
    message.author.kind === 'portal' &&
    !message.author.discord &&
    message.author.id !== null &&
    message.author.id !== meId;

  const stopHold = () => {
    if (hold.current !== null) clearTimeout(hold.current);
    hold.current = null;
  };
  const startHold = (e: React.PointerEvent) => {
    // A mouse has the right button and the ⋯ button; a finger holds.
    if (!sent || e.pointerType === 'mouse') return;
    stopHold();
    hold.current = setTimeout(() => {
      hold.current = null;
      setMenu(true);
    }, HOLD_MS);
  };

  const translate = () => {
    setTranslation({ state: 'loading' });
    actions.translate(message).then(
      (result) => setTranslation({ state: 'done', result }),
      (error: unknown) => setTranslation({ state: 'error', error }),
    );
  };

  const time = new Intl.DateTimeFormat(language, { timeStyle: 'short' }).format(new Date(message.createdAt));
  const reply = message.replyTo;

  return (
    <div
      id={`m-${message.id}`}
      className={clsx(
        'group relative flex gap-3 px-4 py-0.5',
        run.compact ? '' : 'mt-3',
        mentionsMe(message, meId) && 'bg-warning/20',
        !sent && 'opacity-70',
      )}
      style={{ WebkitTouchCallout: 'none' }}
      onPointerDown={startHold}
      onPointerUp={stopHold}
      onPointerCancel={stopHold}
      onPointerLeave={stopHold}
      onContextMenu={(e) => {
        if (!sent) return;
        e.preventDefault();
        setMenu(true);
      }}
    >
      <div className="w-9 shrink-0">
        {!run.compact && <Avatar name={authorName} colorKey={message.author.id ?? authorName} />}
      </div>
      <div className="min-w-0 flex-1">
        {!run.compact && (
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-semibold text-ink">{authorName}</span>
            {message.author.kind === 'portal' && (
              <span className="chip bg-surface-muted text-ink-muted">{t('chat.portalBadge')}</span>
            )}
            {(message.author.kind === 'bot' || message.author.kind === 'webhook') && (
              <span className="chip bg-primary text-white">{t('chat.bot')}</span>
            )}
            <time dateTime={message.createdAt} className="text-xs text-ink-muted">
              {time}
            </time>
          </div>
        )}
        {reply !== null && (
          <button
            type="button"
            className="mb-0.5 block max-w-full truncate text-left text-xs text-ink-muted"
            onClick={() => actions.jumpTo(reply.id)}
          >
            {reply.excerpt === ''
              ? `↪ ${reply.author ?? t('chat.formerMember')}`
              : `↪ ${reply.author ?? t('chat.formerMember')}: ${reply.excerpt}`}
          </button>
        )}
        {message.forwarded && (
          <p className="mb-0.5 flex items-center gap-1 text-xs text-ink-muted">
            <Forward size={12} aria-hidden="true" />
            {t('chat.forwarded')}
          </p>
        )}
        {message.content !== '' && (
          <div className="break-words whitespace-pre-wrap text-ink">
            <Markdown content={message.content} names={names} />
            {message.editedAt !== null && (
              <span className="ml-1 text-xs text-ink-muted">{t('chat.edited')}</span>
            )}
          </div>
        )}
        {message.embeds.map((embed, i) => (
          <EmbedCard key={i} embed={embed} names={names} attachments={message.attachments} />
        ))}
        <Attachments attachments={message.attachments} />
        {message.eventOccurrenceId !== null && me.modules.events && (
          <ChatEventAnswers occurrenceId={message.eventOccurrenceId} />
        )}
        {message.reactions.length > 0 && (
          <ul aria-label={t('chat.reactions')} className="mt-1 flex flex-wrap gap-1">
            {message.reactions.map((r, i) => (
              <li
                key={`${r.emoji.id ?? r.emoji.name}-${i}`}
                className="flex items-center gap-1 rounded-full border border-line bg-surface-muted px-2 py-0.5 text-xs"
              >
                {isMediaUrl(r.emoji.url) ? (
                  <img src={r.emoji.url} alt={`:${r.emoji.name}:`} loading="lazy" className="h-4 w-4" />
                ) : (
                  <span>{r.emoji.name}</span>
                )}
                <span className="text-ink-muted">{r.count}</span>
              </li>
            ))}
          </ul>
        )}
        {translation?.state === 'loading' && (
          <p className="mt-1 flex items-center gap-1 text-xs text-ink-muted">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
            {t('common.loading')}
          </p>
        )}
        {translation?.state === 'error' && (
          <p role="alert" className="mt-1 text-xs text-danger">
            {portalErrorText(translation.error, t)}
          </p>
        )}
        {translation?.state === 'done' &&
          (translation.result.kind === 'translated' ? (
            <div className="mt-1 rounded-lg border-l-4 border-accent bg-surface-muted px-2 py-1 text-sm">
              <div className="break-words whitespace-pre-wrap text-ink">
                <Markdown content={translation.result.text} names={names} />
              </div>
              <p className="mt-1 text-xs text-ink-muted">
                {t('chat.translatedFrom', { language: translation.result.sourceLanguage })} ·{' '}
                <button type="button" className="underline" onClick={() => setTranslation(null)}>
                  {t('chat.showOriginal')}
                </button>
              </p>
            </div>
          ) : (
            <p role="status" className="mt-1 text-xs text-ink-muted">
              {t(`chat.translation.${translation.result.kind}` satisfies MessageKey)}
            </p>
          ))}
        {message.status === 'sending' && (
          <p className="mt-1 flex items-center gap-1 text-xs text-ink-muted">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
            {t('chat.sending')}
          </p>
        )}
        {message.status === 'failed' && (
          <p className="mt-1 text-xs text-danger">
            {t('chat.notSent')}{' '}
            {own && (
              <>
                <button
                  type="button"
                  className="font-medium underline"
                  onClick={() => actions.retry(message)}
                >
                  {t('chat.retry')}
                </button>
                {' · '}
                <button
                  type="button"
                  className="font-medium underline"
                  onClick={() => actions.remove(message)}
                >
                  {t('chat.delete')}
                </button>
              </>
            )}
          </p>
        )}
      </div>
      {sent && (
        <button
          type="button"
          aria-label={t('chat.messageActions')}
          className="absolute top-0 right-2 rounded-full p-2 text-ink-muted opacity-60 group-hover:opacity-100 focus-visible:opacity-100"
          onClick={() => setMenu(true)}
        >
          <MoreHorizontal size={18} aria-hidden="true" />
        </button>
      )}
      {menu && (
        <MessageMenu
          actions={{
            canReply: channel.can.write && !timedOut,
            canTranslate: message.content !== '',
            canEdit: canEditMessage(message, meId) && !timedOut,
            canDelete: canDeleteMessage(message, meId, channel.can.manageMessages, timedOut),
            deleteName: own ? null : authorName,
            canSilence,
          }}
          onClose={() => setMenu(false)}
          onReply={() => actions.reply(message)}
          onTranslate={translate}
          onEdit={() => actions.edit(message)}
          onDelete={() => actions.remove(message)}
          onSilence={() =>
            message.author.id !== null && actions.silence({ id: message.author.id, name: authorName })
          }
        />
      )}
    </div>
  );
}
