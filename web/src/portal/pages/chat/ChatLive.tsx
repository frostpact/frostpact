import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { startChatLive } from '@portal/lib/chatLive';
import { usePortal } from '@portal/lib/session';

/** Opens the stream of the chat while it is on screen and closes it on the way out. Renders nothing. */
export default function ChatLive() {
  const client = useQueryClient();
  const meId = usePortal().identityId;
  useEffect(() => startChatLive(client, meId), [client, meId]);
  return null;
}
