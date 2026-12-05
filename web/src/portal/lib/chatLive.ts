import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type {
  ChatDeleteEvent,
  ChatMessageEvent,
  ChatReactionEvent,
  ForumEventData,
  PortalChannel,
} from '@api/portal';
import { notifySignedOut } from '@shared/api/client';
import { connectLive, type LiveOptions } from '@shared/api/live';
import { keys } from '@portal/api/keys';
import {
  laterId,
  noteDeleted,
  removeMessage,
  replaceMessage,
  setReactions,
  upsertMessage,
  type ChatPage,
} from './chatModel';

const CHANNELS_DEBOUNCE_MS = 1000;
/** The window of the tickets read while the Chat was never opened: its messages are most of the traffic, /me is not needed every second. */
const PLACES_UNKNOWN_DEBOUNCE_MS = 10_000;

type Cache = InfiniteData<ChatPage, string | null> | undefined;

/**
 * The stream of the chat into the cache of TanStack Query: new and edited messages, deletions and reactions in
 * the open conversation, the list of channels read again for the unread counts. A reopened stream asks from the last
 * id it saw (`?after=`); `invalidate` of `chat` (after a replay) reads the chat again. A message that arrives twice
 * (a replay after a reopen) replaces itself by id, so it never shows twice. A message of a conversation that is not
 * loaded is not cached: opening it reads it from the server. A read of a conversation and the stream are two
 * connections with no order: what the stream changes while a read of that conversation is on its way is applied again
 * on its answer.
 */
export function startChatLive(
  client: QueryClient,
  meId: string,
  opts: { open?: LiveOptions['open'] } = {},
): () => void {
  let lastId: string | null = null;
  // One read of the channels per burst: every message of the whole server comes through this stream.
  let channelsTimer: ReturnType<typeof setTimeout> | null = null;
  const refreshChannels = () => {
    if (channelsTimer !== null) return;
    channelsTimer = setTimeout(() => {
      channelsTimer = null;
      void client.invalidateQueries({ queryKey: keys.channels() });
    }, CHANNELS_DEBOUNCE_MS);
  };
  // A ticket, a thread or a post is not in the list of the Chat: its page, the dot of More and the lists of the forums follow.
  let placesTimer: ReturnType<typeof setTimeout> | null = null;
  const refreshPlaces = (channelId: string) => {
    const channels = client.getQueryData<{ channels: PortalChannel[] }>(keys.channels());
    if (channels?.channels.some((c) => c.id === channelId) || placesTimer !== null) return;
    placesTimer = setTimeout(
      () => {
        placesTimer = null;
        void client.invalidateQueries({ queryKey: keys.tickets() });
        void client.invalidateQueries({ queryKey: keys.me() });
        void client.invalidateQueries({ queryKey: keys.forums() });
      },
      channels ? CHANNELS_DEBOUNCE_MS : PLACES_UNKNOWN_DEBOUNCE_MS,
    );
  };
  // A forum changed (a post came, changed or went, or its settings): its page and the counts of the Chat, once a second.
  const forumTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const refreshForum = (forumId: string) => {
    refreshChannels();
    if (forumTimers.has(forumId)) return;
    forumTimers.set(
      forumId,
      setTimeout(() => {
        forumTimers.delete(forumId);
        void client.invalidateQueries({ queryKey: keys.forum(forumId) });
      }, CHANNELS_DEBOUNCE_MS),
    );
  };
  // What the stream changes while a read of a conversation is on its way is kept for that read (its promise in TanStack
  // Query) and applied again, in the same order, on its answer: the answer replaces the whole conversation (a new read,
  // the first page, an older page), and the server may have read a row before an event that the stream brings first.
  // A read that fails, one that a newer read cancels and replaces (the newer one starts after those events), and one of
  // a conversation that left the cache never answer: what was kept for them is never applied.
  const pending = new WeakMap<Promise<unknown>, ((old: Cache) => Cache)[]>();
  const change = (channelId: string, update: (old: Cache) => Cache) => {
    const queryKey = keys.messages(channelId);
    client.setQueryData(queryKey, update);
    const read = client.getQueryCache().find({ queryKey, exact: true })?.promise;
    if (read !== undefined) pending.set(read, [...(pending.get(read) ?? []), update]);
  };
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual === true) return;
    // The answer of a read: its promise is still the one of the query while the answer goes in.
    const read = event.query.promise;
    if (read === undefined) return;
    const updates = pending.get(read);
    if (updates === undefined) return;
    client.setQueryData(event.query.queryKey, (old: Cache) =>
      updates.reduce<Cache>((data, update) => update(data), old),
    );
  });
  const upsert = (event: ChatMessageEvent) =>
    change(event.message.channelId, (old: Cache) => upsertMessage(old, event, meId));
  const stop = connectLive({
    url: () => (lastId === null ? '/api/portal/stream' : `/api/portal/stream?after=${lastId}`),
    onInvalidate: (groups) => {
      if (groups.includes('chat')) void client.invalidateQueries({ queryKey: keys.chat() });
      if (groups.includes('events')) void client.invalidateQueries({ queryKey: keys.events() });
      if (groups.includes('tickets')) void client.invalidateQueries({ queryKey: keys.tickets() });
      if (groups.includes('suggestions')) void client.invalidateQueries({ queryKey: keys.suggestions() });
    },
    onSignedOut: notifySignedOut,
    // An HTTP error closed the stream: it may be a session that ended or a closed portal. /me asks, and a 401 leaves.
    onClosed: () => void client.invalidateQueries({ queryKey: keys.me() }),
    // Notifications are not in the replay of Last-Event-ID: read them again with /me.
    onReconnected: () => {
      void client.invalidateQueries({ queryKey: keys.chat() });
      void client.invalidateQueries({ queryKey: keys.notifications() });
      void client.invalidateQueries({ queryKey: keys.me() });
      void client.invalidateQueries({ queryKey: keys.events() });
      void client.invalidateQueries({ queryKey: keys.tickets() });
      void client.invalidateQueries({ queryKey: keys.suggestions() });
    },
    events: {
      forum: (data) => {
        const event = JSON.parse(data) as ForumEventData;
        if (typeof event.forumId === 'string') refreshForum(event.forumId);
      },
      notification: () => {
        void client.invalidateQueries({ queryKey: keys.notifications() });
        void client.invalidateQueries({ queryKey: keys.me() });
      },
      'chat.message': (data, id) => {
        if (/^\d{1,18}$/.test(id)) lastId = laterId(lastId, id);
        const event = JSON.parse(data) as ChatMessageEvent;
        upsert(event);
        refreshChannels();
        refreshPlaces(event.message.channelId);
      },
      'chat.edit': (data) => {
        const event = JSON.parse(data) as ChatMessageEvent;
        change(event.message.channelId, (old: Cache) => replaceMessage(old, event, meId));
      },
      'chat.delete': (data) => {
        const event = JSON.parse(data) as ChatDeleteEvent;
        noteDeleted(event.id);
        change(event.channelId, (old: Cache) => removeMessage(old, event));
        refreshChannels();
        refreshPlaces(event.channelId);
      },
      'chat.reaction': (data) => {
        const event = JSON.parse(data) as ChatReactionEvent;
        change(event.channelId, (old: Cache) => setReactions(old, event));
      },
    },
    ...(opts.open && { open: opts.open }),
  });
  return () => {
    if (channelsTimer !== null) clearTimeout(channelsTimer);
    channelsTimer = null;
    if (placesTimer !== null) clearTimeout(placesTimer);
    placesTimer = null;
    for (const timer of forumTimers.values()) clearTimeout(timer);
    forumTimers.clear();
    unsubscribe();
    stop();
  };
}
