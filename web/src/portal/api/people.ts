import { useQuery } from '@tanstack/react-query';
import type { PortalPeople } from '@api/portal';
import { apiFetch } from '@shared/api/client';
import { canSearchPeople } from '@portal/lib/people';
import { keys } from './keys';

/**
 * GET /api/portal/people: only for a text the server accepts, `canSearchPeople` (it answers 400 otherwise, and allows 30 reads a minute); the
 * page passes a debounced text, so a key press does not spend the limit.
 */
export function usePeople(q: string) {
  const text = q.trim();
  return useQuery({
    queryKey: keys.people(text),
    enabled: canSearchPeople(text),
    staleTime: 30_000,
    queryFn: ({ signal }) =>
      apiFetch<PortalPeople>(`/api/portal/people?q=${encodeURIComponent(text)}`, { signal }).then(
        (r) => r.people,
      ),
  });
}
