import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  AddTicketUserBody,
  CloseTicketBody,
  OpenTicketBody,
  OpenTicketResult,
  PortalTicket,
  PortalTicketList,
} from '@api/portal';
import { apiFetch } from '@shared/api/client';
import { keys } from './keys';

export function useTickets(enabled = true) {
  return useQuery({
    queryKey: keys.ticketList(),
    enabled,
    queryFn: ({ signal }) => apiFetch<PortalTicketList>('/api/portal/tickets', { signal }),
  });
}

export function useTicket(id: string) {
  return useQuery({
    queryKey: keys.ticket(id),
    queryFn: ({ signal }) =>
      apiFetch<PortalTicket>(`/api/portal/tickets/${encodeURIComponent(id)}`, { signal }),
    // A 403 (closed for this person, or not theirs) is an answer, not a failure to retry.
    retry: false,
  });
}

const invalidateTickets = (client: QueryClient) =>
  Promise.all([
    client.invalidateQueries({ queryKey: keys.tickets() }),
    client.invalidateQueries({ queryKey: keys.me() }),
  ]);

export function useOpenTicket() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: OpenTicketBody) =>
      apiFetch<OpenTicketResult>('/api/portal/tickets', { method: 'POST', body }),
    // Not awaited: the page goes to the new ticket at the answer, without waiting for the lists to be read again.
    onSuccess: () => {
      void invalidateTickets(client);
    },
  });
}

/** Close, Claim and Add user: the ticket and the list are read again after the answer. */
function useTicketAction<B>(id: string, path: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: B) =>
      apiFetch<void>(`/api/portal/tickets/${encodeURIComponent(id)}/${path}`, { method: 'POST', body }),
    // Not awaited: the callbacks of `mutate` (leaving the page, closing the sheet) run at the answer, without waiting for
    // the ticket to be read again.
    onSuccess: () => {
      void invalidateTickets(client);
    },
  });
}
export const useCloseTicket = (id: string) => useTicketAction<CloseTicketBody>(id, 'close');
export const useClaimTicket = (id: string) => useTicketAction<Record<string, never>>(id, 'claim');
export const useAddTicketUser = (id: string) => useTicketAction<AddTicketUserBody>(id, 'add-user');
