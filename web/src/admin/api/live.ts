import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { connectLive, type LiveOptions } from '@shared/api/live';
import { invalidateGroups, keys } from './keys';
import { goToSignIn } from './session';

/** What the stream does to the cache of the staff area. */
export function liveHandlers(
  client: QueryClient,
): Required<Pick<LiveOptions, 'onInvalidate' | 'onSignedOut' | 'onClosed' | 'onReconnected'>> {
  return {
    onInvalidate: (groups) => void invalidateGroups(client, groups),
    onSignedOut: () => goToSignIn(client),
    // An HTTP error closed the stream: it may be a session that ended. /me asks, and a 401 goes to Sign in.
    onClosed: () => void client.invalidateQueries({ queryKey: keys.me() }),
    // Back after a drop: the invalidations of the gap were missed, so everything is read again.
    onReconnected: () => void client.invalidateQueries(),
  };
}

/** The panel's stream, open while the staff area is on screen. */
export function useLiveInvalidation(): void {
  const client = useQueryClient();
  useEffect(() => connectLive({ url: '/api/admin/stream', ...liveHandlers(client) }), [client]);
}
