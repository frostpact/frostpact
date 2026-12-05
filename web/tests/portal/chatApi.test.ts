import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { configureClient } from '@shared/api/client';
import {
  deleteMessage,
  editMessage,
  fetchMessagesPage,
  invalidateChatAfter,
  markRead,
  mentionsPath,
  nextMessagesPageParam,
  retryMessage,
  sendMessage,
  setMuted,
  silencePerson,
  translateMessage,
  uploadImage,
} from '@portal/api/chat';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function stubFetch(answer: Response) {
  const fetchMock = vi.fn().mockResolvedValue(answer);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** The path, the method, the CSRF header and the body of the only call. */
function sent(f: ReturnType<typeof vi.fn>) {
  expect(f).toHaveBeenCalledTimes(1);
  const [path, init] = f.mock.calls[0]! as [
    string,
    { method: string; headers: Record<string, string>; body: string | FormData | undefined },
  ];
  if (init.method !== 'GET') expect(init.headers['X-Portal']).toBe('1');
  const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body;
  return { path, method: init.method, body };
}

beforeAll(() => configureClient({ csrfHeader: 'X-Portal' }));
afterEach(() => vi.unstubAllGlobals());

describe('the calls of the chat', () => {
  it('sendMessage: POST /channels/:id/messages', async () => {
    const f = stubFetch(json(201, { message: {}, names: {} }));
    await sendMessage('31', { content: 'hi', replyToId: '9', uploadIds: ['u1'] });
    expect(sent(f)).toEqual({
      path: '/api/portal/channels/31/messages',
      method: 'POST',
      body: { content: 'hi', replyToId: '9', uploadIds: ['u1'] },
    });
  });

  it('editMessage: PATCH /messages/:id', async () => {
    const f = stubFetch(json(200, { message: {}, names: {} }));
    await editMessage('12', 'new text');
    expect(sent(f)).toEqual({
      path: '/api/portal/messages/12',
      method: 'PATCH',
      body: { content: 'new text' },
    });
  });

  it('deleteMessage: DELETE /messages/:id', async () => {
    const f = stubFetch(new Response(null, { status: 204 }));
    await deleteMessage('12');
    expect(sent(f)).toMatchObject({ path: '/api/portal/messages/12', method: 'DELETE' });
  });

  it('retryMessage: POST /messages/:id/retry', async () => {
    const f = stubFetch(json(200, { message: {}, names: {} }));
    await retryMessage('12');
    expect(sent(f)).toMatchObject({ path: '/api/portal/messages/12/retry', method: 'POST' });
  });

  it('uploadImage: multipart POST /uploads with the file and the channel', async () => {
    const f = stubFetch(json(201, { upload: { id: 'u1', mime: 'image/png', size: 3 } }));
    const file = new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' });
    await expect(uploadImage('31', file)).resolves.toEqual({ id: 'u1', mime: 'image/png', size: 3 });
    const call = sent(f);
    expect(call).toMatchObject({ path: '/api/portal/uploads', method: 'POST' });
    const form = call.body as FormData;
    expect(form.get('channelId')).toBe('31');
    expect((form.get('file') as File).name).toBe('a.png');
  });

  it('translateMessage: POST /messages/:id/translate', async () => {
    const f = stubFetch(json(200, { translation: { kind: 'nothing' } }));
    await expect(translateMessage('12', 'ru')).resolves.toEqual({ kind: 'nothing' });
    expect(sent(f)).toEqual({
      path: '/api/portal/messages/12/translate',
      method: 'POST',
      body: { language: 'ru' },
    });
  });

  it('markRead and setMuted: PUT on the channel', async () => {
    const f = stubFetch(new Response(null, { status: 204 }));
    await markRead('31', '77');
    expect(sent(f)).toEqual({
      path: '/api/portal/channels/31/read',
      method: 'PUT',
      body: { lastReadId: '77' },
    });
    const g = stubFetch(new Response(null, { status: 204 }));
    await setMuted('31', true);
    expect(sent(g)).toEqual({ path: '/api/portal/channels/31/mute', method: 'PUT', body: { muted: true } });
  });

  it('silencePerson: PUT /people/:id/silence', async () => {
    const f = stubFetch(json(200, { until: null }));
    await silencePerson('p-1', 60, 'spam');
    expect(sent(f)).toEqual({
      path: '/api/portal/people/p-1/silence',
      method: 'PUT',
      body: { minutes: 60, reason: 'spam' },
    });
  });

  it('reads a page of messages before an id, and the mentions with the text encoded', async () => {
    const f = stubFetch(json(200, { messages: [], names: {}, hasMore: false }));
    await fetchMessagesPage('31', null);
    expect(sent(f).path).toBe('/api/portal/channels/31/messages');
    const g = stubFetch(json(200, { messages: [], names: {}, hasMore: false }));
    await fetchMessagesPage('31', '40');
    expect(sent(g).path).toBe('/api/portal/channels/31/messages?before=40');
    expect(mentionsPath('31', 'a b&c')).toBe('/api/portal/channels/31/mentions?q=a%20b%26c');
  });

  it('asks the next page from the oldest message, only while there is more', () => {
    const page = (ids: string[], hasMore: boolean) => ({
      messages: ids.map((id) => ({ id }) as never),
      names: { users: {}, roles: {}, channels: {} },
      hasMore,
    });
    expect(nextMessagesPageParam(page(['5', '6'], true))).toBe('5');
    expect(nextMessagesPageParam(page(['5', '6'], false))).toBeUndefined();
    expect(nextMessagesPageParam(page([], true))).toBeUndefined();
  });
});

describe('what each change reads again', () => {
  function run(name: Parameters<typeof invalidateChatAfter>[1], channelId = '31') {
    const calls: unknown[] = [];
    const client = {
      invalidateQueries: (f: { queryKey: unknown }) => {
        calls.push(f.queryKey);
        return Promise.resolve();
      },
    } as unknown as QueryClient;
    void invalidateChatAfter(client, name, channelId);
    return calls;
  }

  it.each([
    ['send', [['portal', 'chat', 'messages', '31']]],
    ['retry', [['portal', 'chat', 'messages', '31']]],
    ['edit', [['portal', 'chat', 'messages', '31']]],
    ['delete', [['portal', 'chat', 'messages', '31']]],
    [
      'markRead',
      [
        ['portal', 'chat', 'channels'],
        ['portal', 'me'],
        ['portal', 'tickets'],
        ['portal', 'chat', 'forum'],
      ],
    ],
    [
      'setMuted',
      [
        ['portal', 'chat', 'channels'],
        ['portal', 'me'],
        ['portal', 'chat', 'forum'],
      ],
    ],
  ] as const)('%s', (name, expected) => {
    expect(run(name)).toEqual(expected);
  });
});
