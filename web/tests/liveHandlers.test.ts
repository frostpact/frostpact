import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { keys } from '@admin/api/keys';
import { liveHandlers } from '@admin/api/live';

function cache() {
  const client = new QueryClient();
  client.setQueryData(keys.me(), { role: 'R4' });
  client.setQueryData(keys.members({}), { rows: [] });
  client.setQueryData(keys.overview(null), {});
  const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
  return { client, stale, handlers: liveHandlers(client) };
}

describe('liveHandlers', () => {
  it('asks /me again when the stream closed for good, so a session that ended goes to Sign in', () => {
    const { stale, handlers } = cache();
    handlers.onClosed();
    expect(stale(keys.me())).toBe(true);
    expect(stale(keys.members({}))).toBe(false);
  });

  it('reads everything again once the stream is back: the invalidations of the gap were missed', () => {
    const { stale, handlers } = cache();
    handlers.onReconnected();
    expect([stale(keys.me()), stale(keys.members({})), stale(keys.overview(null))]).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('invalidates the groups of a stream message only', () => {
    const { stale, handlers } = cache();
    handlers.onInvalidate(['members']);
    expect([stale(keys.me()), stale(keys.members({})), stale(keys.overview(null))]).toEqual([
      false,
      true,
      false,
    ]);
  });
});
