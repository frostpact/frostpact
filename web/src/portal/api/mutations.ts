import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  AddFarmResult,
  PortalChoice,
  PortalLanguage,
  PortalMe,
  RegisterPreview,
  StaffHandoff,
  StaffHandoffBody,
} from '@api/portal';
import { ApiError, apiFetch } from '@shared/api/client';
import { forgetSession, leaveTo } from '@portal/lib/session';
import { pageMeta } from '@shared/platform';
import { keys } from './keys';

/** Ends the session of this browser. */
export const signOut = () => apiFetch<void>('/api/portal/logout', { method: 'POST' });

/**
 * The push of this browser goes off on the way out. The library is loaded only here, and a failure
 * must never keep the person from leaving.
 */
async function pushOff(identityId: string | undefined, opts?: { tellServer: boolean }): Promise<void> {
  if (!identityId) return;
  try {
    const { turnOffPush } = await import('@portal/lib/push');
    await turnOffPush(identityId, opts);
  } catch {
    // The subscription of the browser falls with the session anyway.
  }
}

/** Push off (the server is told while the session still lives), then the session ends. */
export async function logoutFlow(identityId: string | undefined, end: () => Promise<unknown>): Promise<void> {
  await pushOff(identityId);
  await end();
}

/** The data goes first; then the local push, without telling the server (it already forgot it). */
export async function deleteFlow<T>(identityId: string | undefined, remove: () => Promise<T>): Promise<T> {
  const result = await remove();
  await pushOff(identityId, { tellServer: false });
  return result;
}

/**
 * Sign out of this browser: the portal ends its session, the cache goes and the portal opens Sign in. With a hosting
 * platform (the page carries its address), the browser then goes to the platform, which ends the person's session
 * there too.
 */
export function logoutOptions(
  client: QueryClient,
  go: (url: string) => void = leaveTo,
  platformSignOut: string | null = pageMeta('sign-out'),
) {
  return {
    mutationFn: () => logoutFlow(client.getQueryData<PortalMe>(keys.me())?.identityId, signOut),
    onSuccess: () => {
      // Leave first: the empty cache reads /me again, and that 401 must not say "session ended".
      forgetSession();
      go(platformSignOut ?? '/portal/signin');
      client.clear();
    },
  };
}

export function useLogout() {
  const client = useQueryClient();
  return useMutation(logoutOptions(client));
}

/**
 * Uses the personal link. A second tap on the same link answers 410, but the first one already opened
 * the session: if /me answers, the person is in and the 410 is not shown.
 */
export async function consumeLink(code: string): Promise<void> {
  try {
    await apiFetch<{ ok: true }>('/api/portal/link', { method: 'POST', body: { code } });
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 410) throw err;
    try {
      await apiFetch('/api/portal/me');
    } catch {
      throw err;
    }
  }
}

export function useLinkSignIn() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: consumeLink,
    onSuccess: () => client.invalidateQueries({ queryKey: keys.me() }),
  });
}

export function useRegisterLookup() {
  return useMutation({
    mutationFn: (input: { allianceId: string; fid: string }) =>
      apiFetch<RegisterPreview>('/api/portal/register/lookup', { method: 'POST', body: input }),
  });
}

export function useRegister() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { allianceId: string; fid: string; choice: PortalChoice }) =>
      apiFetch<{ allianceTag: string }>('/api/portal/register', { method: 'POST', body: input }),
    // The request is with the staff and the cookie is set. /me is not read on this page: reset, so the home waits for
    // the new one instead of showing the state of before (a rejection, no request) for a moment.
    onSuccess: () => client.resetQueries({ queryKey: keys.me() }),
  });
}

/** After an answer both reads change: /me (the person now has Discord) and the request (it is gone). */
function refreshLinking(client: QueryClient) {
  return Promise.all([
    client.invalidateQueries({ queryKey: keys.me() }),
    client.invalidateQueries({ queryKey: keys.linkRequest() }),
  ]);
}

export function useAnswerLinkRequest() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; answer: 'confirm' | 'deny' }) =>
      apiFetch<void>(`/api/portal/link-requests/${encodeURIComponent(input.id)}`, {
        method: 'POST',
        body: { answer: input.answer },
      }),
    // Also after a failure: "request gone" means the banner has to disappear.
    onSettled: () => refreshLinking(client),
  });
}

/** The language of the person; the page already shows it, the server remembers it for the next visit. */
export const setLanguage = (language: PortalLanguage) =>
  apiFetch<unknown>('/api/portal/me/prefs', { method: 'PUT', body: { language } });

/** What each change of the member pages reads again (the first element of the key is the group). */
const AFTER = {
  setLanguage: [keys.me()],
  signOutOthers: [keys.devices()],
  addFarm: [keys.profile(), keys.giftcodes()],
  addFarmManual: [keys.profile(), keys.giftcodes()],
  removeFarm: [keys.profile(), keys.giftcodes()],
  setAccountGiftcodes: [keys.profile(), keys.giftcodes()],
} as const;

export function invalidateAfter(client: QueryClient, name: keyof typeof AFTER) {
  return Promise.all(AFTER[name].map((queryKey) => client.invalidateQueries({ queryKey })));
}

export function useSetLanguage() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: setLanguage,
    onSettled: () => invalidateAfter(client, 'setLanguage'),
  });
}

/** Ends every other session of the person. */
export const signOutOthers = () =>
  apiFetch<{ signedOut: number }>('/api/portal/me/devices/others', { method: 'DELETE' });

export function useSignOutOthers() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: signOutOthers,
    onSettled: () => invalidateAfter(client, 'signOutOthers'),
  });
}

/** A farm by Player ID; Whiteout Stats may not know it, then the answer asks for the data by hand. */
export const addFarm = (fid: string) =>
  apiFetch<AddFarmResult>('/api/portal/accounts', { method: 'POST', body: { fid } });

export const addFarmManual = (input: { fid: string; nickname: string; state: string }) =>
  apiFetch<AddFarmResult>('/api/portal/accounts/manual', { method: 'POST', body: input });

export const removeFarm = (fid: string) =>
  apiFetch<void>(`/api/portal/accounts/${encodeURIComponent(fid)}`, { method: 'DELETE' });

export const setAccountGiftcodes = (input: { fid: string; on: boolean }) =>
  apiFetch<{ count: number }>(`/api/portal/accounts/${encodeURIComponent(input.fid)}/giftcodes`, {
    method: 'PUT',
    body: { on: input.on },
  });

export function useAddFarm() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: addFarm,
    onSuccess: () => invalidateAfter(client, 'addFarm'),
  });
}

export function useAddFarmManual() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: addFarmManual,
    onSuccess: () => invalidateAfter(client, 'addFarmManual'),
  });
}

export function useRemoveFarm() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: removeFarm,
    onSettled: () => invalidateAfter(client, 'removeFarm'),
  });
}

export function useSetAccountGiftcodes() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: setAccountGiftcodes,
    onSettled: () => invalidateAfter(client, 'setAccountGiftcodes'),
  });
}

/** Delete my data. */
export const deleteMyData = () =>
  apiFetch<unknown>('/api/portal/me', { method: 'DELETE', body: { confirm: 'DELETE' } });

/** The session is over: the cache goes and the portal opens Sign in. */
export function useDeleteMe() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => deleteFlow(client.getQueryData<PortalMe>(keys.me())?.identityId, deleteMyData),
    onSuccess: () => {
      forgetSession();
      leaveTo('/portal/signin');
      client.clear();
    },
  });
}

/** The address of the staff panel with a code of 60 seconds, used once. */
export async function staffHandoff(to: 'home' | 'requests'): Promise<string> {
  const body: StaffHandoffBody = { to };
  return (await apiFetch<StaffHandoff>('/api/portal/staff/handoff', { method: 'POST', body })).url;
}

/** Staff panel in More: the hand-off, then the panel in this tab. */
export function useStaffHandoff() {
  return useMutation({
    mutationFn: () => staffHandoff('home'),
    onSuccess: (url) => window.location.assign(url),
  });
}
