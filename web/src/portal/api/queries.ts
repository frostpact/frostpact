import { useQuery } from '@tanstack/react-query';
import type { PortalDevice, PortalGiftCodes, PortalLinkRequest, PortalMe, PortalProfile } from '@api/portal';
import { apiFetch } from '@shared/api/client';
import { rememberSession } from '@portal/lib/session';
import { keys } from './keys';

/**
 * Who the person is and what the portal shows. Always stale and read again when the tab comes back to the front:
 * a person who is not approved has no stream, so this is how an approval or a closed portal shows up; for
 * a member the stream reads it again too (a notification, a reconnection, a stream closed by an error).
 */
export function usePortalMe() {
  return useQuery({
    queryKey: keys.me(),
    queryFn: async ({ signal }) => {
      const me = await apiFetch<PortalMe>('/api/portal/me', { signal });
      rememberSession();
      return me;
    },
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  });
}

/** The alliances that take requests: the freshness of the client (30 s) is enough, they rarely change. */
export function useAlliances() {
  return useQuery({
    queryKey: keys.alliances(),
    queryFn: ({ signal }) =>
      apiFetch<{ alliances: { id: string; tag: string; name: string }[] }>('/api/portal/register/alliances', {
        signal,
      }).then((r) => r.alliances),
  });
}

/**
 * The Discord account that asks to be linked to this person; only a person without Discord can have one. It is
 * read again when the tab comes back, like /me.
 */
export function useLinkRequest(enabled: boolean) {
  return useQuery({
    queryKey: keys.linkRequest(),
    enabled,
    queryFn: ({ signal }) =>
      apiFetch<{ request: PortalLinkRequest | null }>('/api/portal/link-requests', { signal }).then(
        (r) => r.request,
      ),
    staleTime: 0,
  });
}

/** the gift codes route; not read with the module off (the page sends the person to the Profile). */
export function useGiftCodes(enabled = true) {
  return useQuery({
    queryKey: keys.giftcodes(),
    enabled,
    queryFn: ({ signal }) => apiFetch<PortalGiftCodes>('/api/portal/giftcodes', { signal }),
  });
}

export function useProfile() {
  return useQuery({
    queryKey: keys.profile(),
    queryFn: ({ signal }) => apiFetch<PortalProfile>('/api/portal/profile', { signal }),
  });
}

export function useDevices() {
  return useQuery({
    queryKey: keys.devices(),
    queryFn: ({ signal }) =>
      apiFetch<{ devices: PortalDevice[] }>('/api/portal/me/devices', { signal }).then((r) => r.devices),
  });
}
