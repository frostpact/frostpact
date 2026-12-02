import type { ChatEventType, ChatLiveEvent } from '../../core/live.ts';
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
