import type { ChatEventType, ChatLiveEvent, ForumLiveEvent } from '../../core/live.ts';
import type { BridgeMessageRow } from './repo.ts';

/** The event of the bus for a message that changed: no content, the streams read the row. */
export function chatEvent(
  type: ChatEventType,
  row: Pick<BridgeMessageRow, 'id' | 'channelId' | 'status' | 'authorIdentityId'>,
): ChatLiveEvent {
  return {
    kind: 'chat',
    type,
    channelId: row.channelId,
    messageId: row.id,
    onlyFor: row.status === 'sent' ? null : row.authorIdentityId,
  };
}

/** A forum of the portal changed (a post came, changed or went, or its settings): its page reads it again. */
export function forumEvent(forumId: string): ForumLiveEvent {
  return { kind: 'forum', forumId };
}
