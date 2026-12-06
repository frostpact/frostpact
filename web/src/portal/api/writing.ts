import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PortalWritingDraft, SavedWritingUpdate, WritingDraftBody } from '@api/portal';
import { apiFetch } from '@shared/api/client';
import { keys } from './keys';

const base = '/api/portal/writing/drafts';
const seg = encodeURIComponent;

/** Asks the assistant for a draft: a new post or an update. */
export function useWriteDraft() {
  return useMutation({
    mutationFn: async (body: WritingDraftBody) =>
      (await apiFetch<{ draft: PortalWritingDraft }>(base, { method: 'POST', body })).draft,
  });
}

/** A draft of the person, from `?draft=` (a link of /draft); read once, never again by itself. */
export function useWritingDraft(id: string | null) {
  return useQuery({
    queryKey: keys.writingDraft(id ?? ''),
    queryFn: async () => (await apiFetch<{ draft: PortalWritingDraft }>(`${base}/${seg(id ?? '')}`)).draft,
    enabled: id !== null,
    retry: false,
    staleTime: Infinity,
  });
}

/** Save of an update: the messages of the post change; the conversation and the post are read again. */
export function useSaveUpdate(forumId: string, postId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (draftId: string) =>
      apiFetch<SavedWritingUpdate>(`${base}/${seg(draftId)}/save`, { method: 'POST' }),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: keys.messages(postId) }),
        client.invalidateQueries({ queryKey: keys.forumPost(forumId, postId) }),
      ]),
  });
}
