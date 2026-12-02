import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PortalEvent, PortalEvents, RsvpResult } from '@api/portal';
import { apiFetch } from '@shared/api/client';
import { answerGone, replaceEvent, withAnswer } from '@portal/lib/events';
import { keys } from './keys';

/** How long a read of the events route is fresh: a return to the tab or a new chat card reads again only after this. */
const FRESH_MS = 30_000;

/**
 * The open occurrences of the person (their alliance and the state ones). No stream event says that somebody
 * answered or that a job posted an announcement, so the Events page also reads again every `refetchInterval` ms (the
 * query stops it while the tab is in the background; the chat cards pass none).
 */
export function useEvents(enabled = true, refetchInterval: number | false = false) {
  return useQuery({
    queryKey: keys.events(),
    enabled,
    staleTime: FRESH_MS,
    refetchInterval,
    queryFn: ({ signal }) => apiFetch<PortalEvents>('/api/portal/events', { signal }).then((r) => r.events),
  });
}

/**
 * The answer shows at once; the server confirms (its occurrence replaces ours) or the old list comes back.
 * `onGone`: the occurrence was closed or is no longer there (422 `events.closed`, 404), for the notice of the Events page;
 * it runs from the options, so also when the card has already left the list.
 */
export function useAnswer(onGone?: () => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { occurrenceId: string; option: number }) =>
      apiFetch<RsvpResult>(`/api/portal/occurrences/${encodeURIComponent(input.occurrenceId)}/rsvp`, {
        method: 'PUT',
        body: { option: input.option },
      }),
    onMutate: async ({ occurrenceId, option }) => {
      await client.cancelQueries({ queryKey: keys.events() });
      const before = client.getQueryData<PortalEvent[]>(keys.events());
      client.setQueryData<PortalEvent[] | undefined>(keys.events(), (old) =>
        old?.map((e) => (e.occurrenceId === occurrenceId ? withAnswer(e, option) : e)),
      );
      return { before };
    },
    onSuccess: (res, { occurrenceId }) => {
      client.setQueryData<PortalEvent[] | undefined>(keys.events(), (old) =>
        replaceEvent(old, occurrenceId, res.event),
      );
    },
    onError: (err, _input, context) => {
      if (context?.before) client.setQueryData(keys.events(), context.before);
      if (answerGone(err)) onGone?.();
      // The occurrence may have closed or changed its answers: the truth is on the server.
      void client.invalidateQueries({ queryKey: keys.events() });
    },
  });
}
