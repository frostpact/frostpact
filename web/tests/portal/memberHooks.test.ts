import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { configureClient } from '@shared/api/client';
import { keys } from '@portal/api/keys';

// `useMutation` and `useQuery` hand back their options: a MutationObserver of a real QueryClient runs the mutation, and
// the options of a query are read as they are.
const hold = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => hold.client,
  useMutation: (options: unknown) => options,
  useQuery: (options: unknown) => options,
}));
const { useRegister } = await import('@portal/api/mutations');
const { useGiftCodes } = await import('@portal/api/queries');

beforeAll(() => configureClient({ csrfHeader: 'X-Portal' }));
afterEach(() => vi.unstubAllGlobals());

describe('useRegister', () => {
  it('forgets the old /me before the home opens: the page never shows the state of before', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ allianceTag: 'ELM' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const client = new QueryClient();
    hold.client = client;
    client.setQueryData(keys.me(), { identityId: 'a', member: { status: 'rejected' } });
    const observer = new MutationObserver(client, useRegister() as never);
    await observer.mutate({ allianceId: '1', fid: '411111160', choice: { kind: 'found' } } as never);
    expect(client.getQueryData(keys.me())).toBeUndefined();
  });
});

describe('useGiftCodes', () => {
  it('does not read the gift codes route with the module off', () => {
    expect(useGiftCodes(false)).toMatchObject({ queryKey: keys.giftcodes(), enabled: false });
    expect(useGiftCodes()).toMatchObject({ queryKey: keys.giftcodes(), enabled: true });
  });
});
