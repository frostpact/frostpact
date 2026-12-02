import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import type { PortalEvent } from '@api/portal';
import { configureClient } from '@shared/api/client';
import { keys } from '@portal/api/keys';

// The hooks are called as plain functions: `useMutation` hands back its options, and a MutationObserver of a real
// QueryClient runs them (onMutate, onSuccess, onError), which is all that useAnswer adds to the cache.
const hold = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => hold.client,
  useMutation: (options: unknown) => options,
}));
const { useAnswer } = await import('@portal/api/events');

const joe: PortalEvent = {
  occurrenceId: '7',
  eventId: '3',
  name: 'Crazy Joe',
  emoji: '🧟',
  allianceTag: 'ELM',
  startsAt: '2026-11-24T18:00:00.000Z',
  durationMinutes: 30,
  recurrence: { kind: 'once' },
  status: 'posted',
  answersFrom: null,
  options: ['Yes', 'No'],
  counts: [2, 1],
  mine: 'No',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function setup(onGone?: () => void) {
  const client = new QueryClient();
  hold.client = client;
  client.setQueryData(keys.events(), [joe]);
  const observer = new MutationObserver(client, useAnswer(onGone) as never);
  return { client, observer };
}

beforeAll(() => configureClient({ csrfHeader: 'X-Portal' }));
afterEach(() => vi.unstubAllGlobals());

describe('useAnswer', () => {
  it('moves the counts at once, then takes the occurrence of the server', async () => {
    let answer: (r: Response) => void = () => undefined;
    const fetchMock = vi.fn().mockReturnValue(new Promise<Response>((r) => (answer = r)));
    vi.stubGlobal('fetch', fetchMock);
    const { client, observer } = setup();
    const done = observer.mutate({ occurrenceId: '7', option: 0 } as never);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(client.getQueryData(keys.events())).toEqual([{ ...joe, mine: 'Yes', counts: [3, 0] }]);
    const [path, init] = fetchMock.mock.calls[0]! as [string, { method: string; body: string }];
    expect(path).toBe('/api/portal/occurrences/7/rsvp');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ option: 0 });
    answer(json(200, { event: { ...joe, mine: 'Yes', counts: [4, 0] } }));
    await done;
    expect(client.getQueryData(keys.events())).toEqual([{ ...joe, mine: 'Yes', counts: [4, 0] }]);
  });

  it('takes the occurrence out when the server says it is no longer in the list', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(200, { event: null })));
    const { client, observer } = setup();
    await observer.mutate({ occurrenceId: '7', option: 0 } as never);
    expect(client.getQueryData(keys.events())).toEqual([]);
  });

  it('puts the old list back and reads it again when the server refuses', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(json(422, { error: { code: 'rejected', message: 'x', key: 'events.closed' } })),
    );
    const { client, observer } = setup();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await expect(observer.mutate({ occurrenceId: '7', option: 0 } as never)).rejects.toBeDefined();
    expect(client.getQueryData(keys.events())).toEqual([joe]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.events() });
  });

  it('tells the page when the event was closed or is gone', async () => {
    for (const refusal of [
      json(422, { error: { code: 'rejected', message: 'x', key: 'events.closed' } }),
      json(404, { error: { code: 'not_found', message: 'x' } }),
    ]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(refusal));
      const onGone = vi.fn();
      const { observer } = setup(onGone);
      await expect(observer.mutate({ occurrenceId: '7', option: 0 } as never)).rejects.toBeDefined();
      expect(onGone).toHaveBeenCalledOnce();
    }
  });

  it('does not call it for another refusal', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(json(429, { error: { code: 'rate_limited', message: 'x' } })),
    );
    const onGone = vi.fn();
    const { observer } = setup(onGone);
    await expect(observer.mutate({ occurrenceId: '7', option: 0 } as never)).rejects.toBeDefined();
    expect(onGone).not.toHaveBeenCalled();
  });
});
