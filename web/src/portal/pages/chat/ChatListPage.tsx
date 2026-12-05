import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { BellOff, Images, MessagesSquare, MoreHorizontal } from 'lucide-react';
import type { PortalChannel } from '@api/portal';
import { useChannels } from '@portal/api/channels';
import { useSetMuted } from '@portal/api/chat';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { PageError } from '@portal/layout/PageError';
import { unreadLabel } from '@portal/lib/chatModel';
import { portalErrorText } from '@portal/lib/errors';
import { channelPath } from '@portal/lib/forums';
import { homePath } from '@portal/lib/present';
import { usePortal } from '@portal/lib/session';
import { groupChannels } from '@portal/lib/chatView';
import Badge from '@shared/ui/Badge';
import { Skeleton } from '@shared/ui/Skeleton';
import { BottomSheet } from './MessageMenu';

const HOLD_MS = 500;

/** The name of a row of the Chat: `#` for a channel, the icon of a forum or of a media channel (named for a screen reader). */
export function ChannelName({
  channel,
}: {
  channel: Pick<PortalChannel, 'name' | 'forumType' | 'unread' | 'muted'>;
}) {
  const t = useT();
  const tone = channel.unread > 0 && !channel.muted ? 'font-semibold text-ink' : 'text-ink-muted';
  if (channel.forumType === null)
    return <span className={`min-w-0 flex-1 truncate ${tone}`}>{`# ${channel.name}`}</span>;
  const Icon = channel.forumType === 'media' ? Images : MessagesSquare;
  return (
    <span className={`flex min-w-0 flex-1 items-center gap-1.5 ${tone}`}>
      <Icon
        size={16}
        role="img"
        aria-label={t(channel.forumType === 'media' ? 'forums.media' : 'forums.forum')}
        className="shrink-0"
      />
      <span className="truncate">{channel.name}</span>
    </span>
  );
}

function ChannelRow({ channel }: { channel: PortalChannel }) {
  const t = useT();
  const mute = useSetMuted(channel.id);
  const [sheet, setSheet] = useState(false);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const stop = () => {
    if (hold.current !== null) clearTimeout(hold.current);
    hold.current = null;
  };
  return (
    <li className="flex flex-wrap items-center">
      <Link
        to={channelPath(channel)}
        className="flex min-h-14 min-w-0 flex-1 items-center gap-2 px-4"
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse') return;
          held.current = false;
          stop();
          hold.current = setTimeout(() => {
            held.current = true;
            setSheet(true);
          }, HOLD_MS);
        }}
        onPointerUp={stop}
        onPointerCancel={stop}
        onPointerLeave={stop}
        onContextMenu={(e) => {
          e.preventDefault();
          setSheet(true);
        }}
        onClick={(e) => {
          // The hold opened the sheet; letting go must not also open the channel.
          if (held.current) {
            e.preventDefault();
            held.current = false;
          }
        }}
      >
        <ChannelName channel={channel} />
        {channel.mentions > 0 && (
          <span
            role="img"
            aria-label={t('chat.mentionBadge')}
            className="grid h-5 w-5 place-items-center rounded-full bg-danger text-xs font-bold text-white"
          >
            @
          </span>
        )}
        {channel.unread > 0 && (
          <Badge tone={channel.muted ? 'neutral' : 'primary'}>
            <span aria-hidden="true">{unreadLabel(channel.unread)}</span>
            <span className="sr-only">{t('chat.unreadCount', { count: channel.unread })}</span>
          </Badge>
        )}
        {channel.muted && (
          <BellOff size={16} role="img" aria-label={t('chat.muted')} className="text-ink-muted" />
        )}
      </Link>
      <button
        type="button"
        aria-label={t('chat.channelActions')}
        className="grid h-14 w-12 shrink-0 place-items-center text-ink-muted"
        onClick={() => setSheet(true)}
      >
        <MoreHorizontal size={20} aria-hidden="true" />
      </button>
      {sheet && (
        <BottomSheet
          title={channel.forumType === null ? `# ${channel.name}` : channel.name}
          onClose={() => setSheet(false)}
        >
          <button
            type="button"
            className="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-base hover:bg-surface-muted"
            onClick={() => {
              mute.mutate(!channel.muted);
              setSheet(false);
            }}
          >
            <BellOff size={20} aria-hidden="true" />
            {channel.kind === 'forum'
              ? channel.muted
                ? t('forums.unmute')
                : t('forums.mute')
              : channel.muted
                ? t('chat.unmute')
                : t('chat.mute')}
          </button>
        </BottomSheet>
      )}
      {mute.isError && <Alert text={portalErrorText(mute.error, t)} className="m-2 basis-full" />}
    </li>
  );
}

/** The channels of the portal by category, with unread counts, mentions and mute. */
export default function ChatListPage() {
  const me = usePortal();
  // Without the chat the list is not there: the start page, not an error of the channels read.
  if (!me.modules.chat) return <Navigate to={homePath(me)} replace />;
  return <ChannelList />;
}

function ChannelList() {
  const t = useT();
  const query = useChannels();
  const location = useLocation();
  const navigate = useNavigate();
  // The state of the history outlives a reload: read it once, then clear it, so the notice shows only once.
  const [gone] = useState(() => (location.state as { gone?: boolean } | null)?.gone === true);
  useEffect(() => {
    if (gone) navigate(location.pathname, { replace: true, state: null });
    // Once, on arrival.
  }, []); // oxlint-disable-line react-hooks/exhaustive-deps
  const groups = groupChannels(query.data ?? []);
  return (
    <div className="space-y-4">
      <h1 className="font-display text-xl font-bold text-primary dark:text-white">{t('chat.title')}</h1>
      {gone && <Alert text={t('chat.channelGone')} />}
      {query.isPending && <Skeleton className="h-40 w-full" />}
      {query.isError && !query.data && <PageError error={query.error} retry={() => void query.refetch()} />}
      {query.data && query.data.length === 0 && (
        <p className="card p-5 text-sm text-ink-muted">{t('chat.noChannels')}</p>
      )}
      {groups.map((g) => (
        <section key={g.category?.id ?? 'none'} className="card overflow-hidden">
          <h2 className="px-4 pt-3 text-xs font-semibold tracking-wide text-ink-muted uppercase">
            {g.category?.name ?? t('chat.noCategory')}
          </h2>
          <ul className="divide-y divide-line">
            {g.channels.map((c) => (
              <ChannelRow key={c.id} channel={c} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
