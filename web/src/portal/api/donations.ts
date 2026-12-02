import { useQuery } from '@tanstack/react-query';
import type { PortalDonations } from '@api/portal';
import { apiFetch } from '@shared/api/client';
import { keys } from './keys';

export function useDonations() {
  return useQuery({
    queryKey: keys.donations(),
    staleTime: 60_000,
    queryFn: ({ signal }) => apiFetch<PortalDonations>('/api/portal/donations', { signal }),
  });
}
