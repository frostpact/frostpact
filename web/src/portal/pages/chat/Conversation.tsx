import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import type { PortalChannel, PortalMe, PortalMessage } from '@api/portal';
import {
  translateMessage,
  useDeleteMessage,
  useMarkRead,
  useMessages,
  useRetryMessage,
} from '@portal/api/chat';
import { pickLanguage, useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { PageError } from '@portal/layout/PageError';
import { useWatching } from '@portal/lib/watching';
import { flatten, isVisibleTo, type ChatData } from '@portal/lib/chatModel';
import { portalErrorText } from '@portal/lib/errors';
import { contentToDraft } from '@portal/lib/chatView';
import { ApiError } from '@shared/api/client';
import { prefersReducedMotion } from '@shared/lib/reducedMotion';
import { Skeleton } from '@shared/ui/Skeleton';
import Composer, { type ComposerDraft } from './Composer';
import type { ItemActions } from './MessageItem';
import MessageList from './MessageList';
import SilenceSheet from './SilenceSheet';

const READ_EVERY_MS = 2000;

export interface ConversationProps {
  channel: PortalChannel;
  me: PortalMe;
  /** The heading of the page: "# general", "Ticket #0042 · Report", the title of a suggestion. */
  title: string;
  /** Where the arrow leads, and its label. */
  backTo: string;
  backLabel: string;
  /** Under the heading, above the messages: the card of the ticket or of the suggestion (scrolls on its own). */
  header?: ReactNode;
  /** Shown in place of the composer when nobody writes there (a closed suggestion). */
  closedNote?: string;
  /** The name of the log and of the composer for a screen reader; the default is the channel's ("# general"). */
  label?: string;
  /** The messages answered 403 or 404: the place is gone for this person. */
  onGone: () => void;
}

function BackLink({ to, label }: { to: string; label: string }) {
  return (
    <Link to={to} aria-label={label} className="grid h-12 w-12 shrink-0 place-items-center text-ink">
      <ChevronLeft size={24} aria-hidden="true" />
    </Link>
  );
}

function SkeletonRows() {
  return (
    <div className="flex-1 space-y-3 p-4">
      <Skeleton className="h-10 w-3/4" />
      <Skeleton className="h-10 w-1/2" />
      <Skeleton className="h-10 w-2/3" />
    </div>
  );
}

/** The page of a conversation before its place is known: the empty heading and three rows. */
export function ConversationSkeleton({ backTo, backLabel }: { backTo: string; backLabel: string }) {
  return (
    <div className="mx-auto flex h-dvh max-w-lg flex-col bg-surface-page">
      <header className="flex items-center gap-1 border-b border-line bg-surface px-2 pt-[env(safe-area-inset-top)]">
        <BackLink to={backTo} label={backLabel} />
      </header>
      <SkeletonRows />
    </div>
  );
}

/** The conversation of a place (a channel, a ticket, a suggestion), full screen: the way back is the arrow. */
export default function Conversation({
  channel,
  me,
  title,
  backTo,
  backLabel,
  header,
  closedNote,
  label,
  onGone,
}: ConversationProps) {
  const t = useT();
  const channelId = channel.id;
  const messages = useMessages(channelId);
  const remove = useDeleteMessage(channelId);
  const retry = useRetryMessage(channelId);
  const mark = useMarkRead(channelId);
  useWatching(channelId);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [replyTo, setReplyTo] = useState<{ id: string; name: string } | null>(null);
  const [editing, setEditing] = useState<ComposerDraft | null>(null);
  const [silencing, setSilencing] = useState<{ id: string; name: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // The first message that was unread when the channel opened: decided once, the counts change as it is read.
  const [divider, setDivider] = useState<string | null | undefined>(undefined);

  const { messages: all, names } = useMemo(
    () => flatten(messages.data as ChatData | undefined),
    [messages.data],
  );
  const visible = useMemo(() => all.filter((m) => isVisibleTo(m, me.identityId)), [all, me.identityId]);

  if (divider === undefined && messages.isSuccess) {
    setDivider(
      channel.unread > 0 && channel.unread <= visible.length
        ? visible[visible.length - channel.unread]!.id
        : null,
    );
  }

  const lastSent = useMemo(() => visible.findLast((m) => m.status === 'sent')?.id ?? null, [visible]);
  const { mutate: markRead } = mark;
  const marked = useRef<string | null>(null);
  const inFlight = useRef<string | null>(null);
  const markedAt = useRef(0);
  // Read up to the last message while the page is in view: on opening, on return to the tab, on each new message.
  // The last id counts as read only once the server said so: a failed read is tried again at the next trigger.
  useEffect(() => {
    if (lastSent === null) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (
        document.visibilityState !== 'visible' ||
        marked.current === lastSent ||
        inFlight.current === lastSent
      )
        return;
      const wait = markedAt.current + READ_EVERY_MS - Date.now();
      if (wait > 0) {
        timer = setTimeout(run, wait);
        return;
      }
      inFlight.current = lastSent;
      markedAt.current = Date.now();
      markRead(lastSent, {
        onSuccess: () => {
          marked.current = lastSent;
        },
        onSettled: () => {
          if (inFlight.current === lastSent) inFlight.current = null;
        },
      });
    };
    run();
    document.addEventListener('visibilitychange', run);
    return () => {
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener('visibilitychange', run);
    };
  }, [lastSent, markRead]);

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = messages;
  const loadOlder = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const language = me.language ?? pickLanguage(navigator.languages);
  const fail = (err: unknown) => setActionError(portalErrorText(err, t));
  const actions: ItemActions = {
    reply: (m: PortalMessage) => {
      setEditing(null);
      setReplyTo({ id: m.id, name: m.author.name ?? t('chat.formerMember') });
    },
    edit: (m: PortalMessage) => {
      setReplyTo(null);
      setEditing({
        messageId: m.id,
        isReply: m.replyTo !== null,
        ...contentToDraft(m.content, names),
      });
    },
    remove: (m: PortalMessage) => {
      setActionError(null);
      remove.mutate(m.id, { onError: fail });
    },
    retry: (m: PortalMessage) => {
      setActionError(null);
      retry.mutate(m.id, { onError: fail });
    },
    silence: setSilencing,
    // A smooth scroll only for who has not asked the system for reduced motion (the CSS cannot stop this one).
    jumpTo: (id: string) =>
      document
        .getElementById(`m-${id}`)
        ?.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' }),
    translate: (m: PortalMessage) => translateMessage(m.id, language),
  };

  // The place is gone for this person: a 403 or 404 on the messages.
  const status = messages.error instanceof ApiError ? messages.error.status : 0;
  const gone = status === 403 || status === 404;
  // `onGone` is read through a ref: a new function at each render of the parent must not run the effect again.
  const goneRef = useRef(onGone);
  useEffect(() => {
    goneRef.current = onGone;
  });
  useEffect(() => {
    if (gone) goneRef.current();
  }, [gone]);

  // oxlint-disable-next-line react/purity -- the clock only decides whether the composer shows now
  const silenced = me.silencedUntil !== null && Date.parse(me.silencedUntil) > Date.now();

  return (
    <div className="mx-auto flex h-dvh max-w-lg flex-col bg-surface-page">
      <header className="flex items-center gap-1 border-b border-line bg-surface px-2 pt-[env(safe-area-inset-top)]">
        <BackLink to={backTo} label={backLabel} />
        <h1 className="min-w-0 truncate font-display text-lg font-bold text-primary dark:text-white">
          {title}
        </h1>
      </header>
      {header && <div className="max-h-[40dvh] overflow-y-auto border-b border-line">{header}</div>}
      {messages.isPending ? (
        <SkeletonRows />
      ) : messages.isError && !messages.data ? (
        <div className="grid flex-1 place-items-center p-4">
          <PageError error={messages.error} retry={() => void messages.refetch()} />
        </div>
      ) : (
        <MessageList
          scrollRef={scrollRef}
          messages={visible}
          names={names}
          me={me}
          channel={channel}
          timedOut={silenced}
          dividerId={divider ?? null}
          hasMore={hasNextPage}
          loadingOlder={isFetchingNextPage}
          onLoadOlder={loadOlder}
          actions={actions}
          label={label}
        />
      )}
      <Alert text={actionError ?? undefined} className="mx-4 mb-2" />
      {closedNote !== undefined ? (
        <p className="p-4 text-sm text-ink-muted">{closedNote}</p>
      ) : (
        <Composer
          channel={channel}
          me={me}
          silenced={silenced}
          label={label}
          replyTo={replyTo}
          editing={editing}
          onCancelReply={() => setReplyTo(null)}
          onCancelEdit={() => setEditing(null)}
          onSent={() =>
            requestAnimationFrame(() => {
              const el = scrollRef.current;
              if (el) el.scrollTop = el.scrollHeight;
            })
          }
        />
      )}
      {silencing && <SilenceSheet person={silencing} onClose={() => setSilencing(null)} />}
    </div>
  );
}
