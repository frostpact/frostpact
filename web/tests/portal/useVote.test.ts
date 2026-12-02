import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import type { PortalSuggestion } from '@api/portal';
import { configureClient } from '@shared/api/client';
import { keys } from '@portal/api/keys';

// The hooks are called as plain functions: `useMutation` hands back its options, and a MutationObserver of a real
// QueryClient runs them (onMutate, onSuccess, onError), which is all that useVote adds to the cache.
const hold = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => hold.client,
  useMutation: (options: unknown) => options,
}));
const { useVote } = await import('@portal/api/suggestions');

const base: PortalSuggestion = {
  id: '7',
  title: 'T',
  status: 'open',
  allianceTag: null,
  up: 3,
  down: 1,
  myVote: 1,
  createdAt: '2026-11-30T10:00:00.000Z',
  body: 'B',
  author: null,
  anonymous: true,
  statusReason: null,
  own: false,
  canVote: true,
  canChangeStatus: false,
  thread: null,
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function setup() {
  const client = new QueryClient();
  hold.client = client;
  client.setQueryData(keys.suggestion('7'), base);
  const observer = new MutationObserver(client, useVote('7') as never);
  return { client, observer };
}

beforeAll(() => configureClient({ csrfHeader: 'X-Portal' }));
afterEach(() => vi.unstubAllGlobals());

describe('useVote', () => {
  it('moves the counts at once and then takes the ones of the server', async () => {
    let answer: (r: Response) => void = () => undefined;
    const fetchMock = vi.fn().mockReturnValue(new Promise<Response>((r) => (answer = r)));
    vi.stubGlobal('fetch', fetchMock);
    const { client, observer } = setup();
    const done = observer.mutate(-1 as never);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(client.getQueryData(keys.suggestion('7'))).toMatchObject({ up: 2, down: 2, myVote: -1 });
    const [path, init] = fetchMock.mock.calls[0]! as [string, { method: string; body: string }];
    expect(path).toBe('/api/portal/suggestions/7/vote');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ value: -1 });
    answer(json(200, { up: 2, down: 5, myVote: -1 }));
    await done;
    expect(client.getQueryData(keys.suggestion('7'))).toMatchObject({
      up: 2,
      down: 5,
      myVote: -1,
      title: 'T',
    });
  });

  it('puts the old counts back when the server refuses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(403, { error: 'forbidden' })));
    const { client, observer } = setup();
    await expect(observer.mutate(null as never)).rejects.toBeDefined();
    expect(client.getQueryData(keys.suggestion('7'))).toEqual(base);
  });
});
