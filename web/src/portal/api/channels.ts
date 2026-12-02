import { useQuery } from '@tanstack/react-query';
import type { PortalChannel } from '@api/portal';
import { apiFetch } from '@shared/api/client';
import { keys } from './keys';

// Kept apart from api/chat.ts: the bottom bar (first page) reads the channels and must not pull in the whole chat API.

/** The channels the person sees, with what they can do in each and their unread counts. */
export function useChannels(enabled = true) {
  return useQuery({
    enabled,
    queryKey: keys.channels(),
    queryFn: ({ signal }) => apiFetch<{ channels: PortalChannel[] }>('/api/portal/channels', { signal }),
    select: (data) => data.channels,
  });
}

/** The badge of the bottom bar: the channels that are not muted and have unread messages (like `PortalMe.unread`). */
export function unreadChannelCount(channels: readonly Pick<PortalChannel, 'unread' | 'muted'>[]): number {
  return channels.filter((c) => c.unread > 0 && !c.muted).length;
}
