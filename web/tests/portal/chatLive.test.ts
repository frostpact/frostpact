import { afterEach, describe, expect, it, vi } from 'vitest';
import { InfiniteQueryObserver, QueryClient, type InfiniteData } from '@tanstack/react-query';
import type { PortalMessage } from '@api/portal';
import { setSignedOutHandler } from '@shared/api/client';
import type { EventSourceLike } from '@shared/api/live';
import { invalidateChatAfter, nextMessagesPageParam } from '@portal/api/chat';
import { keys } from '@portal/api/keys';
import { startChatLive } from '@portal/lib/chatLive';
import { addMessage, forgetDeleted } from '@portal/lib/chatModel';
import type { ChatPage } from '@portal/lib/chatModel';

class FakeSource implements EventSourceLike {
  readyState = 1;
  closed = false;
  readonly listeners = new Map<string, ((e: MessageEvent<string>) => void)[]>();
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  addEventListener(type: string, listener: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  emit(type: string, data: unknown, lastEventId = '') {
    const event = new MessageEvent(type, {
      data: typeof data === 'string' ? data : JSON.stringify(data),
      lastEventId,
    });
    for (const l of this.listeners.get(type) ?? []) l(event);
  }
  fail() {
    this.readyState = 2;
    this.emit('error', '');
  }
}

const names = { users: {}, roles: {}, channels: {} };
const msg = (id: string, extra: Partial<PortalMessage> = {}): PortalMessage => ({
  id,
  channelId: '31',
  author: { id: 'other', name: 'Other', kind: 'discord', discord: true },
  content: `m${id}`,
  replyTo: null,
  embeds: [],
  attachments: [],
  reactions: [],
  mentioned: [],
  viaPortal: false,
  status: 'sent',
  createdAt: '2026-11-27T10:00:00.000Z',
  editedAt: null,
  eventOccurrenceId: null,
  forwarded: false,
  ...extra,
});

/** The author of the messages of the person on the page ("me"). */
const own = { author: { id: 'me', name: 'Me', kind: 'portal' as const, discord: false }, viaPortal: true };
const pageOf = (messages: PortalMessage[], hasMore = false): ChatPage => ({ messages, names, hasMore });

function setup() {
  const client = new QueryClient();
  const initial: InfiniteData<ChatPage, string | null> = {
    pages: [{ messages: [msg('1')], names, hasMore: false }],
    pageParams: [null],
  };
  client.setQueryData(keys.messages('31'), initial);
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const sources: FakeSource[] = [];
  const stop = startChatLive(client, 'me', {
    open: (url) => {
      const s = new FakeSource(url);
      sources.push(s);
      return s;
    },
  });
  const cached = () =>
    (client.getQueryData(keys.messages('31')) as InfiniteData<ChatPage, string | null>).pages[0]!.messages;
  return { client, sources, invalidate, stop, cached };
}

afterEach(() => {
  vi.useRealTimers();
  setSignedOutHandler(() => {});
  forgetDeleted();
});

describe('startChatLive', () => {
  it('puts a new message in the cache once, even when it arrives twice', () => {
    const { sources, cached } = setup();
    expect(sources[0]?.url).toBe('/api/portal/stream');
    sources[0]!.emit('chat.message', { message: msg('2'), names }, '2');
    sources[0]!.emit('chat.message', { message: msg('2', { content: 'again' }), names }, '2');
    expect(cached().map((m) => [m.id, m.content])).toEqual([
      ['1', 'm1'],
      ['2', 'again'],
    ]);
  });

  it('reads a forum and the channels again on the event of a forum, once per second', async () => {
    vi.useFakeTimers();
    const { sources, invalidate, stop } = setup();
    sources[0]!.emit('forum', { forumId: '77' });
    sources[0]!.emit('forum', { forumId: '77' });
    await vi.advanceTimersByTimeAsync(1000);
    const read = invalidate.mock.calls.map(([f]) => JSON.stringify((f as { queryKey: unknown }).queryKey));
    expect(read.filter((k) => k === JSON.stringify(['portal', 'chat', 'forum', '77']))).toHaveLength(1);
    expect(read).toContain(JSON.stringify(['portal', 'chat', 'channels']));
    stop();
  });

  it('reads the forums again when a message comes in a place that is not in the list of the Chat', async () => {
    vi.useFakeTimers();
    const { client, sources, invalidate, stop } = setup();
    client.setQueryData(keys.channels(), { channels: [] });
    sources[0]!.emit('chat.message', { message: msg('5', { channelId: '88' }), names }, '5');
    await vi.advanceTimersByTimeAsync(1000);
    expect(invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown }).queryKey)).toContainEqual([
      'portal',
      'chat',
      'forum',
    ]);
    stop();
  });

  it('reads the channels once per burst of messages, after a second', async () => {
    vi.useFakeTimers();
    const { sources, invalidate } = setup();
    for (const id of ['2', '3', '4']) sources[0]!.emit('chat.message', { message: msg(id), names }, id);
    const channels = () =>
      invalidate.mock.calls.filter(([f]) => JSON.stringify(f?.queryKey) === JSON.stringify(keys.channels()))
        .length;
    expect(channels()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(channels()).toBe(1);
    sources[0]!.emit('chat.delete', { channelId: '31', id: '2' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(channels()).toBe(2);
  });

  it('does not read the channels after the stream was stopped', async () => {
    vi.useFakeTimers();
    const { sources, invalidate, stop } = setup();
    sources[0]!.emit('chat.message', { message: msg('2'), names }, '2');
    stop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: keys.channels() });
  });

  it('asks /me when the stream closes for good, so a ended session leaves instead of reopening forever', () => {
    const { sources, invalidate } = setup();
    sources[0]!.fail();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.me() });
  });

  it('does not add an edited or reacted message that is not loaded', () => {
    const { sources, cached } = setup();
    sources[0]!.emit('chat.edit', { message: msg('0', { content: 'old one' }), names });
    sources[0]!.emit('chat.reaction', { channelId: '31', id: '0', reactions: [] });
    expect(cached().map((m) => m.id)).toEqual(['1']);
  });

  it('applies edits, reactions and deletions to the open conversation', () => {
    const { sources, cached } = setup();
    sources[0]!.emit('chat.edit', { message: msg('1', { content: 'edited' }), names });
    expect(cached()[0]?.content).toBe('edited');
    sources[0]!.emit('chat.reaction', {
      channelId: '31',
      id: '1',
      reactions: [{ emoji: { id: null, name: 'x', url: null }, count: 1 }],
    });
    expect(cached()[0]?.reactions).toHaveLength(1);
    sources[0]!.emit('chat.delete', { channelId: '31', id: '1' });
    expect(cached()).toEqual([]);
  });

  it('ignores a message it cannot read and a failed message of another person', () => {
    const { sources, cached } = setup();
    sources[0]!.emit('chat.message', 'not json', '3');
    sources[0]!.emit('chat.message', { message: msg('4', { status: 'failed' }), names }, '');
    expect(cached().map((m) => m.id)).toEqual(['1']);
  });

  it('reads the chat again on invalidate of chat', () => {
    const { sources, invalidate } = setup();
    sources[0]!.emit('invalidate', { groups: ['chat'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.chat() });
  });

  it('reopens from the biggest id it saw, after a wait that grows (a 429 closes the stream for good)', async () => {
    vi.useFakeTimers();
    const { sources } = setup();
    sources[0]!.emit('chat.message', { message: msg('9'), names }, '9');
    sources[0]!.emit('chat.message', { message: msg('5'), names }, '5');
    sources[0]!.fail();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sources[1]?.url).toBe('/api/portal/stream?after=9');
    sources[1]!.fail();
    await vi.advanceTimersByTimeAsync(9000);
    expect(sources).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sources).toHaveLength(3);
  });

  it('signs out on signed_out and closes with the returned function', () => {
    const handler = vi.fn();
    setSignedOutHandler(handler);
    const { sources, stop } = setup();
    sources[0]!.emit('signed_out', '{}');
    expect(handler).toHaveBeenCalledOnce();
    const second = setup();
    second.stop();
    expect(second.sources[0]?.closed).toBe(true);
    stop();
  });

  it('reads the notifications and /me on a notification, and the events on invalidate of events', () => {
    const { sources, invalidate } = setup();
    sources[0]!.emit('notification', { id: '5', type: 'approved', params: {}, createdAt: '', read: false });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.notifications() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.me() });
    sources[0]!.emit('invalidate', { groups: ['events'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.events() });
  });

  it('reads the chat, the notifications, /me and the events again after a reconnection (they are not in the replay)', async () => {
    vi.useFakeTimers();
    const { sources, invalidate } = setup();
    sources[0]!.fail();
    await vi.advanceTimersByTimeAsync(5000);
    invalidate.mockClear();
    sources[1]!.emit('open', '');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.chat() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.notifications() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.me() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.events() });
  });

  it('reads the tickets and the suggestions again on their invalidations', () => {
    const { sources, invalidate } = setup();
    sources[0]!.emit('invalidate', { groups: ['tickets'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.tickets() });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: keys.suggestions() });
    sources[0]!.emit('invalidate', { groups: ['suggestions'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.suggestions() });
  });

  it('reads the tickets and /me once per burst for a message of a place that is not in the Chat', async () => {
    vi.useFakeTimers();
    const { client, sources, invalidate } = setup();
    client.setQueryData(keys.channels(), { channels: [{ id: '31' }] });
    const count = (key: readonly unknown[]) =>
      invalidate.mock.calls.filter(([f]) => JSON.stringify(f?.queryKey) === JSON.stringify(key)).length;
    // A ticket's channel: not in the list.
    for (const id of ['2', '3', '4'])
      sources[0]!.emit('chat.message', { message: msg(id, { channelId: '77' }), names }, id);
    await vi.advanceTimersByTimeAsync(1000);
    expect(count(keys.tickets())).toBe(1);
    expect(count(keys.me())).toBe(1);
    // A channel of the list: only the channels.
    sources[0]!.emit('chat.message', { message: msg('5'), names }, '5');
    await vi.advanceTimersByTimeAsync(1000);
    expect(count(keys.tickets())).toBe(1);
    expect(count(keys.me())).toBe(1);
    sources[0]!.emit('chat.delete', { channelId: '77', id: '2' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(count(keys.tickets())).toBe(2);
  });

  it('reads the tickets and /me with a longer window while the list of channels was never read', async () => {
    vi.useFakeTimers();
    const { sources, invalidate } = setup();
    sources[0]!.emit('chat.message', { message: msg('2', { channelId: '77' }), names }, '2');
    await vi.advanceTimersByTimeAsync(9000);
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: keys.tickets() });
    await vi.advanceTimersByTimeAsync(1000);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.tickets() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.me() });
  });

  it('reads the tickets and the suggestions again after a reconnection', async () => {
    vi.useFakeTimers();
    const { sources, invalidate } = setup();
    sources[0]!.fail();
    await vi.advanceTimersByTimeAsync(5000);
    invalidate.mockClear();
    sources[1]!.emit('open', '');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.tickets() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.suggestions() });
  });

  it('does not bring back with the answer of the POST a message the stream already deleted', () => {
    const { client, sources, cached } = setup();
    sources[0]!.emit('chat.message', { message: msg('2', { ...own, status: 'sending' }), names }, '');
    sources[0]!.emit('chat.delete', { channelId: '31', id: '2' });
    // The answer of the POST comes last (Composer, `into`).
    client.setQueryData(keys.messages('31'), (old: InfiniteData<ChatPage, string | null> | undefined) =>
      addMessage(old, { message: msg('2', { ...own, status: 'sending' }), names }, 'me'),
    );
    expect(cached().map((m) => m.id)).toEqual(['1']);
  });
});

/** What closes the conversations a test opened: after the test, even when one of its expectations failed. */
const opened: (() => void)[] = [];

/**
 * The conversation of channel 31 open on screen (an observer, as the page has one) on a server whose every read waits
 * for the test: `reads[n]` answers or fails the n-th read.
 */
function openConversation() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const sources: FakeSource[] = [];
  const stop = startChatLive(client, 'me', {
    open: (url) => {
      const s = new FakeSource(url);
      sources.push(s);
      return s;
    },
  });
  const reads: { resolve: (page: ChatPage) => void; reject: (err: Error) => void }[] = [];
  const observer = new InfiniteQueryObserver(client, {
    queryKey: keys.messages('31'),
    initialPageParam: null as string | null,
    queryFn: () => new Promise<ChatPage>((resolve, reject) => reads.push({ resolve, reject })),
    getNextPageParam: nextMessagesPageParam,
  });
  const unsubscribe = observer.subscribe(() => undefined);
  const data = () => client.getQueryData<InfiniteData<ChatPage, string | null>>(keys.messages('31'));
  const find = (id: string) =>
    data()
      ?.pages.flatMap((p) => p.messages)
      .find((m) => m.id === id);
  const statusOf = (id: string) => find(id)?.status ?? 'absent';
  const contentOf = (id: string) => find(id)?.content ?? 'absent';
  const asked = (n: number) => vi.waitFor(() => expect(reads).toHaveLength(n));
  const idle = () =>
    vi.waitFor(() => expect(client.getQueryState(keys.messages('31'))?.fetchStatus).toBe('idle'));
  opened.push(() => {
    unsubscribe();
    stop();
  });
  return { client, sources, reads, observer, data, statusOf, contentOf, asked, idle, stop };
}

describe('a read of a conversation and the stream, two connections with no order', () => {
  afterEach(() => {
    for (const close of opened.splice(0)) close();
  });

  it('keeps a failed that the stream said while the read after the send was on its way', async () => {
    const c = openConversation();
    await c.asked(1);
    c.reads[0]!.resolve(pageOf([msg('5', { ...own, status: 'sending' })]));
    await c.idle();
    // onSettled of the POST reads the page again: the server reads the row while it is still sending…
    void invalidateChatAfter(c.client, 'send', '31');
    await c.asked(2);
    // …the delivery fails meanwhile, and the stream says so before the answer of the read.
    c.sources[0]!.emit('chat.edit', { message: msg('5', { ...own, status: 'failed' }), names });
    c.reads[1]!.resolve(pageOf([msg('5', { ...own, status: 'sending' })]));
    await c.idle();
    expect(c.statusOf('5')).toBe('failed');
  });

  it('keeps a sent that the stream said while the read after a Retry was on its way', async () => {
    const c = openConversation();
    await c.asked(1);
    c.reads[0]!.resolve(pageOf([msg('5', { ...own, status: 'failed' })]));
    await c.idle();
    c.sources[0]!.emit('chat.edit', { message: msg('5', { ...own, status: 'sending' }), names });
    void invalidateChatAfter(c.client, 'retry', '31');
    await c.asked(2);
    c.sources[0]!.emit('chat.message', { message: msg('5', { ...own, status: 'sent' }), names }, '5');
    c.reads[1]!.resolve(pageOf([msg('5', { ...own, status: 'sending' })]));
    await c.idle();
    expect(c.statusOf('5')).toBe('sent');
  });

  it('keeps a delete that the stream said while a read was on its way', async () => {
    const c = openConversation();
    await c.asked(1);
    c.reads[0]!.resolve(pageOf([msg('5'), msg('6')]));
    await c.idle();
    void invalidateChatAfter(c.client, 'edit', '31');
    await c.asked(2);
    c.sources[0]!.emit('chat.delete', { channelId: '31', id: '6' });
    c.reads[1]!.resolve(pageOf([msg('5'), msg('6')]));
    await c.idle();
    expect(c.statusOf('6')).toBe('absent');
  });

  it('keeps a message that arrived while the first page was read', async () => {
    const c = openConversation();
    await c.asked(1);
    c.sources[0]!.emit('chat.message', { message: msg('7'), names }, '7');
    c.reads[0]!.resolve(pageOf([msg('6')]));
    await c.idle();
    expect(c.data()?.pages[0]?.messages.map((m) => m.id)).toEqual(['6', '7']);
  });

  it('keeps a new message that arrived while an older page was read (Load older)', async () => {
    const c = openConversation();
    await c.asked(1);
    c.reads[0]!.resolve(pageOf([msg('50'), msg('51')], true));
    await c.idle();
    const older = c.observer.fetchNextPage();
    await c.asked(2);
    c.sources[0]!.emit('chat.message', { message: msg('52'), names }, '52');
    c.reads[1]!.resolve(pageOf([msg('48'), msg('49')]));
    await older;
    expect(c.data()?.pages.map((p) => p.messages.map((m) => m.id))).toEqual([
      ['50', '51', '52'],
      ['48', '49'],
    ]);
  });

  it('applies nothing again after a read that failed: the next read stands as it is', async () => {
    const c = openConversation();
    await c.asked(1);
    c.reads[0]!.resolve(pageOf([msg('5', { ...own, status: 'sending' })]));
    await c.idle();
    void invalidateChatAfter(c.client, 'send', '31');
    await c.asked(2);
    c.sources[0]!.emit('chat.edit', { message: msg('5', { ...own, status: 'failed' }), names });
    c.reads[1]!.reject(new Error('offline'));
    await c.idle();
    expect(c.statusOf('5')).toBe('failed');
    // A later read is newer than that event: what it says stays.
    void invalidateChatAfter(c.client, 'retry', '31');
    await c.asked(3);
    c.reads[2]!.resolve(pageOf([msg('5', { ...own, status: 'sent' })]));
    await c.idle();
    expect(c.statusOf('5')).toBe('sent');
  });

  it('keeps a reaction that the stream said while a read was on its way', async () => {
    const c = openConversation();
    await c.asked(1);
    c.reads[0]!.resolve(pageOf([msg('5')]));
    await c.idle();
    void invalidateChatAfter(c.client, 'edit', '31');
    await c.asked(2);
    const reactions = [{ emoji: { id: null, name: 'x', url: null }, count: 1 }];
    c.sources[0]!.emit('chat.reaction', { channelId: '31', id: '5', reactions });
    c.reads[1]!.resolve(pageOf([msg('5')]));
    await c.idle();
    expect(c.data()?.pages[0]?.messages[0]?.reactions).toEqual(reactions);
  });

  it('applies nothing again on a read that took the place of the one the stream spoke during', async () => {
    const c = openConversation();
    await c.asked(1);
    c.reads[0]!.resolve(pageOf([msg('5', { content: 'v0' })]));
    await c.idle();
    void invalidateChatAfter(c.client, 'edit', '31');
    await c.asked(2);
    // Said while the first read is on its way…
    c.sources[0]!.emit('chat.message', { message: msg('6'), names }, '6');
    c.sources[0]!.emit('chat.edit', { message: msg('5', { content: 'v1' }), names });
    // …then a second read cancels it and takes its place: it starts after both events.
    void invalidateChatAfter(c.client, 'edit', '31');
    await c.asked(3);
    // The server changed since, and the stream never brings those changes (lost while it was disconnected).
    c.reads[2]!.resolve(pageOf([msg('5', { content: 'v2' })]));
    await c.idle();
    expect(c.data()?.pages[0]?.messages.map((m) => [m.id, m.content])).toEqual([['5', 'v2']]);
  });

  it('applies nothing again on the read of a conversation that left the cache meanwhile (a sign-out clears it)', async () => {
    const c = openConversation();
    await c.asked(1);
    c.reads[0]!.resolve(pageOf([msg('5', { content: 'v0' })]));
    await c.idle();
    void invalidateChatAfter(c.client, 'edit', '31');
    await c.asked(2);
    c.sources[0]!.emit('chat.edit', { message: msg('5', { content: 'v1' }), names });
    c.client.clear();
    // Opened again, the conversation is read from the start: the server has v2 by now.
    void c.observer.refetch();
    await c.asked(3);
    c.reads[2]!.resolve(pageOf([msg('5', { content: 'v2' })]));
    await c.idle();
    expect(c.contentOf('5')).toBe('v2');
  });

  it('applies nothing again once the stream is stopped', async () => {
    const c = openConversation();
    await c.asked(1);
    c.reads[0]!.resolve(pageOf([msg('5', { content: 'v0' })]));
    await c.idle();
    void invalidateChatAfter(c.client, 'edit', '31');
    await c.asked(2);
    c.sources[0]!.emit('chat.edit', { message: msg('5', { content: 'v1' }), names });
    c.stop();
    c.reads[1]!.resolve(pageOf([msg('5', { content: 'v2' })]));
    await c.idle();
    expect(c.contentOf('5')).toBe('v2');
  });
});
