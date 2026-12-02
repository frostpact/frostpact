import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type {
  PortalSuggestion,
  PortalSuggestionList,
  PortalVote,
  SuggestionBody,
  SuggestionCreated,
  SuggestionStatusBody,
  VoteResult,
} from '@api/portal';
import { apiFetch } from '@shared/api/client';
import { optimisticVote, suggestionsPath, withVote, type SuggestionFilters } from '@portal/lib/suggestions';
import { keys } from './keys';

export function useSuggestions(filters: SuggestionFilters) {
  return useInfiniteQuery({
    queryKey: keys.suggestionList(filters),
    initialPageParam: null as string | null,
    // The list stays on screen (and so do the alliances of the filter) while the next filter loads.
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam, signal }) =>
      apiFetch<PortalSuggestionList>(suggestionsPath(filters, pageParam), { signal }),
    getNextPageParam: (last) => (last.hasMore ? last.suggestions.at(-1)?.id : undefined),
  });
}

export function useSuggestion(id: string) {
  return useQuery({
    queryKey: keys.suggestion(id),
    queryFn: ({ signal }) =>
      apiFetch<PortalSuggestion>(`/api/portal/suggestions/${encodeURIComponent(id)}`, { signal }),
    // A 403 (a forum this person does not see) is an answer, not a failure to retry.
    retry: false,
  });
}

export function useCreateSuggestion() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: SuggestionBody) =>
      apiFetch<SuggestionCreated>('/api/portal/suggestions', { method: 'POST', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.suggestions() }),
  });
}

/**
 * The caller passes `voteAfter(myVote, pressed)`. The counts move at once; the server answers with the
 * counts read again from the database (they replace ours) or the old ones come back. Votes are not in the audit, so
 * the counts of the others show on the next read.
 */
export function useVote(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (value: PortalVote | null) =>
      apiFetch<VoteResult>(`/api/portal/suggestions/${encodeURIComponent(id)}/vote`, {
        method: 'PUT',
        body: { value },
      }),
    onMutate: async (value) => {
      await client.cancelQueries({ queryKey: keys.suggestion(id) });
      const before = client.getQueryData<PortalSuggestion>(keys.suggestion(id));
      client.setQueryData<PortalSuggestion | undefined>(keys.suggestion(id), (old) =>
        old ? optimisticVote(old, value) : old,
      );
      return { before };
    },
    onSuccess: (result) => {
      client.setQueryData<PortalSuggestion | undefined>(keys.suggestion(id), (old) =>
        old ? withVote(old, result) : old,
      );
      void client.invalidateQueries({ queryKey: keys.suggestions() });
    },
    onError: (_err, _value, context) => {
      if (context?.before) client.setQueryData(keys.suggestion(id), context.before);
      void client.invalidateQueries({ queryKey: keys.suggestions() });
    },
  });
}

export function useSetSuggestionStatus(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: SuggestionStatusBody) =>
      apiFetch<void>(`/api/portal/suggestions/${encodeURIComponent(id)}/status`, { method: 'PUT', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.suggestions() }),
  });
}
