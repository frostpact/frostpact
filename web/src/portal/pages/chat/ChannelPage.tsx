import { Navigate, useNavigate, useParams } from 'react-router-dom';
import type { PortalMe } from '@api/portal';
import { useChannels } from '@portal/api/channels';
import { useMessages } from '@portal/api/chat';
import { useT } from '@portal/i18n';
import { forumPath } from '@portal/lib/forums';
import { homePath } from '@portal/lib/present';
import { usePortal } from '@portal/lib/session';
import Conversation, { ConversationSkeleton } from './Conversation';

/** The conversation of a channel, full screen (no bottom bar): the way back is the arrow, not the bar. */
export default function ChannelPage() {
  const { channelId = '' } = useParams();
  const me = usePortal();
  // Like the pages of the shell: only an approved member, and only with the chat on.
  if (me.member?.status !== 'approved') return <Navigate to="/" replace />;
  if (!me.modules.chat) return <Navigate to={homePath(me)} replace />;
  return <ChatChannel key={channelId} channelId={channelId} me={me} />;
}

function ChatChannel({ channelId, me }: { channelId: string; me: PortalMe }) {
  const t = useT();
  const navigate = useNavigate();
  const channels = useChannels();
  // Starts the first page of messages together with the channels (the same query the conversation reads).
  useMessages(channelId);
  const channel = channels.data?.find((c) => c.id === channelId);
  // The channel is gone for this person: no longer in the list.
  if (channels.isSuccess && channel === undefined)
    return <Navigate to="/chat" replace state={{ gone: true }} />;
  // A forum has its own page: an address of the chat that names one leads there.
  if (channel?.kind === 'forum') return <Navigate to={forumPath(channel.id)} replace />;
  if (!channel) return <ConversationSkeleton backTo="/chat" backLabel={t('chat.back')} />;
  return (
    <Conversation
      channel={channel}
      me={me}
      title={`# ${channel.name}`}
      backTo="/chat"
      backLabel={t('chat.back')}
      onGone={() => navigate('/chat', { replace: true, state: { gone: true } })}
    />
  );
}
