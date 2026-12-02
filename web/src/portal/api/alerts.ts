import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CalendarLink,
  PortalCalendar,
  PortalLanguage,
  PortalMe,
  PortalNotificationList,
  PushPrefs,
} from '@api/portal';
import { apiFetch } from '@shared/api/client';
import { keys } from './keys';

/** The public key of the server for the pushes; null: the pushes are off on this server. */
export function usePushKey() {
  return useQuery({
    queryKey: keys.pushKey(),
    queryFn: ({ signal }) =>
      apiFetch<{ key: string | null }>('/api/portal/push/key', { signal }).then((r) => r.key),
    staleTime: 5 * 60_000,
  });
}

/** The choices of the pushes; the page shows the new value at once and reads /me again. */
export function useSetPushPrefs() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (push: Partial<PushPrefs>) =>
      apiFetch<void>('/api/portal/me/prefs', { method: 'PUT', body: { push } }),
    onMutate: async (push) => {
      await client.cancelQueries({ queryKey: keys.me() });
      const before = client.getQueryData<PortalMe>(keys.me());
      if (before) client.setQueryData<PortalMe>(keys.me(), { ...before, push: { ...before.push, ...push } });
      return { before };
    },
    onError: (_err, _push, ctx) => {
      if (ctx?.before) client.setQueryData(keys.me(), ctx.before);
    },
    onSettled: () => client.invalidateQueries({ queryKey: keys.me() }),
  });
}

/** The bell (the last 30 days, newest first). */
export function useNotifications(enabled = true) {
  return useQuery({
    queryKey: keys.notifications(),
    enabled,
    queryFn: ({ signal }) => apiFetch<PortalNotificationList>('/api/portal/notifications', { signal }),
  });
}

/** Everything up to this id is read; the bell and the count of /me are read again. */
export function useMarkNotificationsRead() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (upTo: string) =>
      apiFetch<{ unread: number }>('/api/portal/notifications/read', { method: 'PUT', body: { upTo } }),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: keys.notifications() }),
        client.invalidateQueries({ queryKey: keys.me() }),
      ]),
  });
}

/** Whether the person has a calendar address (the address itself is shown only once). */
export function useCalendar() {
  return useQuery({
    queryKey: keys.calendar(),
    queryFn: ({ signal }) => apiFetch<PortalCalendar>('/api/portal/calendar', { signal }),
  });
}

/** A new address, which replaces the old one; the language is the one of the portal. */
export function useResetCalendar() {
  const client = useQueryClient();
  return useMutation({
    // The address is shown once: the cache of mutations must not keep it.
    gcTime: 0,
    mutationFn: (language: PortalLanguage) =>
      apiFetch<CalendarLink>('/api/portal/calendar/reset', { method: 'POST', body: { language } }),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.calendar() }),
  });
}
