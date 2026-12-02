import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@shared/api/client';

/** 30 s fresh, 5 min in memory, one retry only for a network error of a read (the rules of the panel). */
export function createPortalQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: true,
        retry: (count, err) => count < 1 && err instanceof ApiError && err.code === 'network',
      },
      mutations: { retry: false },
    },
  });
}
