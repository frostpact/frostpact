import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { ActionResult } from '@api/core';
import type {
  AddBody,
  AiSettingsBody,
  AiSettingsInfo,
  AddCodeResult,
  AddDetailsBody,
  AddPreview,
  AddResult,
  AllianceBody,
  AllianceResult,
  AttendanceMatrix,
  DonationSettings,
  DonationSettingsBody,
  EventCreateBody,
  EventSaveResult,
  EventStatusResult,
  EventUpdateBody,
  LogoutBody,
  MarkResult,
  OccurrenceDetail,
  PortalLinkResult,
  QueryGroup,
  QueueResult,
  Rank,
} from '@api/admin';
import { errorText } from '@admin/layout/PageState';
import { matrixWithMark, occurrenceWithMark, occurrenceWithRow } from '@admin/lib/attendance';
import { feedback } from '@admin/store/ui';
import { apiFetch, ApiError } from '@shared/api/client';
import { invalidateGroups, keys } from './keys';
import { forgetSession, leaveTo } from './session';
import { underBase } from '@shared/basePath';
import { pageMeta } from '@shared/platform';

export const SIGN_OUT_FAILED = 'Could not sign out. Try again.';

/**
 * Sign out: only once the server ended the session the cache goes and the browser goes to Sign in. A failure
 * (403 csrf, a 502 while the bot restarts, no network) keeps the page and says so: the session may still be open.
 */
export function signOutOptions(
  client: QueryClient,
  go: (url: string) => void = leaveTo,
  platformSignOut: string | null = pageMeta('sign-out'),
) {
  return {
    // With a hosting platform the panel has no session of its own to end: the platform does it.
    mutationFn: (body: LogoutBody = {}) =>
      platformSignOut === null ? apiFetch<void>('/auth/logout', { method: 'POST', body }) : Promise.resolve(),
    onSuccess: () => {
      forgetSession();
      client.clear();
      go(platformSignOut ?? underBase('/admin/login'));
    },
    onError: (err: unknown) =>
      feedback(SIGN_OUT_FAILED, err instanceof ApiError ? err.message : undefined, 'error'),
  };
}

export function useSignOut() {
  const client = useQueryClient();
  return useMutation(signOutOptions(client));
}

/** The groups each action makes stale once the server did it. */
export const INVALIDATES = {
  changeRank: ['members', 'member', 'overview', 'activity'],
  transferMember: ['members', 'member', 'overview', 'requests', 'activity'],
  removeMember: ['members', 'member', 'overview', 'activity'],
  // The page Diplomats lists the role too.
  setDiplomat: ['members', 'member', 'diplomats'],
  setDiplomatRole: ['diplomats', 'members', 'member'],
  approve: ['requests', 'members', 'overview', 'activity'],
  reject: ['requests', 'members', 'overview', 'activity'],
  addConfirm: ['members', 'requests', 'overview', 'activity'],
  createEvent: ['events', 'overview', 'activity'],
  updateEvent: ['events', 'event', 'occurrence', 'attendance', 'overview', 'activity'],
  pauseEvent: ['events', 'event', 'overview', 'activity'],
  resumeEvent: ['events', 'event', 'overview', 'activity'],
  skipNext: ['events', 'event', 'attendance', 'overview', 'activity'],
  cancelOccurrence: ['events', 'event', 'attendance', 'activity'],
  deleteEvent: ['events', 'attendance', 'overview', 'activity'],
  // The past occurrences of the event page show the marks too.
  markAttendance: ['occurrence', 'attendance', 'event', 'member', 'members', 'overview'],
  markFromAnswers: ['occurrence', 'attendance', 'event', 'members', 'overview', 'activity'],
  addGiftCode: ['giftcodes', 'overview', 'activity'],
  pauseQueue: ['giftcodes', 'giftcode', 'activity'],
  resumeQueue: ['giftcodes', 'giftcode', 'activity'],
  saveDonationSettings: ['donation-settings', 'donations', 'activity'],
  addAlliance: ['alliances', 'me', 'activity'],
  archiveAlliance: ['alliances', 'me', 'members', 'overview', 'activity'],
  // The card Portal of the member page lives in the group `member`; the list shows who has no Discord.
  createPortalLink: ['members', 'member', 'activity'],
  revokePortalSessions: ['members', 'member', 'activity'],
  linkDiscord: ['members', 'member', 'activity'],
  setPortalChannel: ['portal-channels', 'activity'],
  silenceMember: ['member', 'activity'],
  saveAiSettings: ['ai-settings', 'ai-usage', 'activity'],
} as const satisfies Record<string, readonly QueryGroup[]>;

const member = (id: string, action: string) => `/api/admin/members/${encodeURIComponent(id)}/${action}`;
const event = (id: string, action = '') =>
  `/api/admin/events/${encodeURIComponent(id)}${action === '' ? '' : `/${action}`}`;
const occurrence = (id: string, action: string) =>
  `/api/admin/occurrences/${encodeURIComponent(id)}/${action}`;
const request = (id: string, action: string) => `/api/admin/requests/${encodeURIComponent(id)}/${action}`;
const addSession = (sessionId: string, step: string) =>
  `/api/admin/members/add/${encodeURIComponent(sessionId)}/${step}`;

/**
 * An action of the panel: no optimism, the groups go stale once the server answered and the
 * pages on screen read again in the background. The page shows its own toast with the notes of the server.
 */
export function actionOptions<V, R>(
  client: QueryClient,
  run: (vars: V) => Promise<R>,
  groups: readonly QueryGroup[],
) {
  return {
    mutationFn: run,
    onSuccess: () => void invalidateGroups(client, groups),
  };
}

function useAction<V, R>(run: (vars: V) => Promise<R>, groups: readonly QueryGroup[]) {
  const client = useQueryClient();
  return useMutation(actionOptions(client, run, groups));
}

/**
 * The actions whose answer carries a personal sign-in link (the personal link route, and Add member without Discord): with gcTime 0 the MutationCache
 * lets the url go as soon as the page resets the mutation when the modal closes, not 5 minutes later.
 */
export function linkActionOptions<V, R>(
  client: QueryClient,
  run: (vars: V) => Promise<R>,
  groups: readonly QueryGroup[],
) {
  return { ...actionOptions(client, run, groups), gcTime: 0 };
}

function useLinkAction<V, R>(run: (vars: V) => Promise<R>, groups: readonly QueryGroup[]) {
  const client = useQueryClient();
  return useMutation(linkActionOptions(client, run, groups));
}

export const changeRank = ({ id, rank }: { id: string; rank: Rank }) =>
  apiFetch<ActionResult>(member(id, 'rank'), { method: 'POST', body: { rank } });
export const transferMember = ({ id, allianceId }: { id: string; allianceId: string }) =>
  apiFetch<ActionResult>(member(id, 'transfer'), { method: 'POST', body: { allianceId } });
export const removeMember = ({ id }: { id: string }) =>
  apiFetch<ActionResult>(member(id, 'remove'), { method: 'POST', body: {} });
export const setDiplomat = ({ id, on }: { id: string; on: boolean }) =>
  apiFetch<ActionResult>(member(id, 'diplomat'), { method: 'PUT', body: { on } });
/** The Diplomat role of any user of the server, member or not (the page Diplomats). */
export const setDiplomatRole = ({ userId, on }: { userId: string; on: boolean }) =>
  apiFetch<ActionResult>(`/api/admin/diplomats/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    body: { on },
  });
export const approveRequest = ({ id, rank }: { id: string; rank: Rank }) =>
  apiFetch<ActionResult>(request(id, 'approve'), { method: 'POST', body: { rank } });
export const rejectRequest = ({ id, reason }: { id: string; reason: string }) =>
  apiFetch<ActionResult>(request(id, 'reject'), { method: 'POST', body: { reason } });
/** A new personal link to the portal: shown once, in PortalLinkModal; the mutation is reset when the modal closes. */
export const createPortalLink = (id: string) =>
  apiFetch<PortalLinkResult>(member(id, 'portal-link'), { method: 'POST', body: {} });
/** Links a channel to the portal chat or unlinks it (Admins only). */
export const setPortalChannel = ({ channelId, on }: { channelId: string; on: boolean }) =>
  apiFetch<ActionResult>(`/api/admin/portal/channels/${encodeURIComponent(channelId)}`, {
    method: 'PUT',
    body: { on },
  });
/** Silences a member without Discord in the portal; minutes: null lifts the silence. */
export const silenceMember = ({
  id,
  minutes,
  reason,
}: {
  id: string;
  minutes: number | null;
  reason: string;
}) => apiFetch<ActionResult>(member(id, 'silence'), { method: 'PUT', body: { minutes, reason } });
/** Signs the member out of the portal on every device. */
export const revokePortalSessions = (id: string) =>
  apiFetch<ActionResult>(member(id, 'portal-sessions'), { method: 'DELETE' });
/** Gives a member without Discord a Discord account. */
export const linkDiscord = ({ id, userId }: { id: string; userId: string }) =>
  apiFetch<ActionResult>(member(id, 'discord'), { method: 'PUT', body: { userId } });
export const addLookup = (body: AddBody) =>
  apiFetch<AddPreview>('/api/admin/members/add', { method: 'POST', body });
export const addDetails = ({ sessionId, ...body }: AddDetailsBody & { sessionId: string }) =>
  apiFetch<AddPreview>(addSession(sessionId, 'details'), { method: 'POST', body });
export const addConfirm = ({ sessionId }: { sessionId: string }) =>
  apiFetch<AddResult>(addSession(sessionId, 'confirm'), { method: 'POST', body: {} });
export const addCancel = ({ sessionId }: { sessionId: string }) =>
  apiFetch<void>(addSession(sessionId, 'cancel'), { method: 'POST', body: {} });

export const createEvent = (body: EventCreateBody) =>
  apiFetch<EventSaveResult>('/api/admin/events', { method: 'POST', body });
export const updateEvent = ({ id, body }: { id: string; body: EventUpdateBody }) =>
  apiFetch<EventSaveResult>(event(id), { method: 'PUT', body });
export const pauseEvent = ({ id }: { id: string }) =>
  apiFetch<EventStatusResult>(event(id, 'pause'), { method: 'POST', body: {} });
export const resumeEvent = ({ id }: { id: string }) =>
  apiFetch<EventStatusResult>(event(id, 'resume'), { method: 'POST', body: {} });
export const skipNext = ({ id }: { id: string }) =>
  apiFetch<ActionResult>(event(id, 'skip-next'), { method: 'POST', body: {} });
/** The announcement kept at its old date after an edit moved the schedule. */
export const cancelOccurrence = ({ id, occurrenceId }: { id: string; occurrenceId: string }) =>
  apiFetch<ActionResult>(event(id, `occurrences/${encodeURIComponent(occurrenceId)}/cancel`), {
    method: 'POST',
    body: {},
  });
export const deleteEvent = ({ id }: { id: string }) =>
  apiFetch<ActionResult>(event(id), { method: 'DELETE' });
export interface MarkVars {
  occurrenceId: string;
  memberId: string;
  present: boolean;
}
export const markAttendance = ({ occurrenceId, memberId, present }: MarkVars) =>
  apiFetch<MarkResult>(occurrence(occurrenceId, `attendance/${encodeURIComponent(memberId)}`), {
    method: 'PUT',
    body: { present },
  });
export const markFromAnswers = ({ occurrenceId }: { occurrenceId: string }) =>
  apiFetch<OccurrenceDetail>(occurrence(occurrenceId, 'attendance/from-answers'), {
    method: 'POST',
    body: {},
  });

export const addGiftCode = ({ code }: { code: string }) =>
  apiFetch<AddCodeResult>('/api/admin/giftcodes', { method: 'POST', body: { code } });
/** The note says why, in #bot-log and on the queue card; none from /giftcode pause. */
export const pauseQueue = ({ note }: { note?: string }) =>
  apiFetch<QueueResult>('/api/admin/giftcodes/queue/pause', {
    method: 'POST',
    body: note === undefined ? {} : { note },
  });
export const resumeQueue = () =>
  apiFetch<QueueResult>('/api/admin/giftcodes/queue/resume', { method: 'POST', body: {} });
export const saveDonationSettings = (body: DonationSettingsBody) =>
  apiFetch<DonationSettings>('/api/admin/donations/settings', { method: 'PUT', body });
export const addAlliance = (body: AllianceBody) =>
  apiFetch<AllianceResult>('/api/admin/alliances', { method: 'POST', body });
export const saveAiSettings = (body: AiSettingsBody) =>
  apiFetch<AiSettingsInfo>('/api/admin/ai/settings', { method: 'PUT', body });

export const archiveAlliance = ({ id }: { id: string }) =>
  apiFetch<AllianceResult>(`/api/admin/alliances/${encodeURIComponent(id)}/archive`, {
    method: 'POST',
    body: {},
  });

interface MarkContext {
  occurrence: OccurrenceDetail | undefined;
  matrices: [readonly unknown[], AttendanceMatrix | undefined][];
}

/**
 * The mark route, the one optimistic change of the panel: the occurrence page and every matrix on
 * screen show the mark at once; a refusal puts them back as they were and says why in a toast. Repeatable, without
 * effects on Discord, done in bursts.
 */
export function markOptions(client: QueryClient) {
  return {
    mutationFn: markAttendance,
    onMutate: async (vars: MarkVars): Promise<MarkContext> => {
      await client.cancelQueries({ queryKey: keys.occurrence(vars.occurrenceId) });
      await client.cancelQueries({ queryKey: ['attendance'] });
      const detail = client.getQueryData<OccurrenceDetail>(keys.occurrence(vars.occurrenceId));
      const matrices = client.getQueriesData<AttendanceMatrix>({ queryKey: ['attendance'] });
      if (detail) {
        client.setQueryData(
          keys.occurrence(vars.occurrenceId),
          occurrenceWithMark(detail, vars.memberId, vars.present),
        );
      }
      for (const [key, matrix] of matrices) {
        if (matrix)
          client.setQueryData(key, matrixWithMark(matrix, vars.occurrenceId, vars.memberId, vars.present));
      }
      return { occurrence: detail, matrices };
    },
    onError: (err: unknown, vars: MarkVars, ctx: MarkContext | undefined) => {
      if (ctx?.occurrence) client.setQueryData(keys.occurrence(vars.occurrenceId), ctx.occurrence);
      for (const [key, matrix] of ctx?.matrices ?? []) client.setQueryData(key, matrix);
      actionFailed(err);
    },
    onSuccess: (result: MarkResult, vars: MarkVars) => {
      const detail = client.getQueryData<OccurrenceDetail>(keys.occurrence(vars.occurrenceId));
      if (detail)
        client.setQueryData(keys.occurrence(vars.occurrenceId), occurrenceWithRow(detail, result.row));
    },
    onSettled: () => void invalidateGroups(client, INVALIDATES.markAttendance),
  };
}

export const useChangeRank = () => useAction(changeRank, INVALIDATES.changeRank);
export const useTransferMember = () => useAction(transferMember, INVALIDATES.transferMember);
export const useRemoveMember = () => useAction(removeMember, INVALIDATES.removeMember);
export const useSetDiplomat = () => useAction(setDiplomat, INVALIDATES.setDiplomat);
export const useSetDiplomatRole = () => useAction(setDiplomatRole, INVALIDATES.setDiplomatRole);
export const useApprove = () => useAction(approveRequest, INVALIDATES.approve);
export const useReject = () => useAction(rejectRequest, INVALIDATES.reject);
/** The steps before Confirm change nothing on the server but the preview: nothing to invalidate. */
export const useAddLookup = () => useMutation({ mutationFn: addLookup });
export const useAddDetails = () => useMutation({ mutationFn: addDetails });
export const useAddConfirm = () => useLinkAction(addConfirm, INVALIDATES.addConfirm);
export const useAddCancel = () => useMutation({ mutationFn: addCancel });
export const useCreateEvent = () => useAction(createEvent, INVALIDATES.createEvent);
export const useUpdateEvent = () => useAction(updateEvent, INVALIDATES.updateEvent);
export const usePauseEvent = () => useAction(pauseEvent, INVALIDATES.pauseEvent);
export const useResumeEvent = () => useAction(resumeEvent, INVALIDATES.resumeEvent);
export const useSkipNext = () => useAction(skipNext, INVALIDATES.skipNext);
export const useCancelOccurrence = () => useAction(cancelOccurrence, INVALIDATES.cancelOccurrence);
export const useDeleteEvent = () => useAction(deleteEvent, INVALIDATES.deleteEvent);
export function useMarkAttendance() {
  const client = useQueryClient();
  return useMutation(markOptions(client));
}
export const useAddGiftCode = () => useAction(addGiftCode, INVALIDATES.addGiftCode);
export const usePauseQueue = () => useAction(pauseQueue, INVALIDATES.pauseQueue);
export const useResumeQueue = () => useAction(resumeQueue, INVALIDATES.resumeQueue);
export const useSaveDonationSettings = () =>
  useAction(saveDonationSettings, INVALIDATES.saveDonationSettings);
export const useCreatePortalLink = () => useLinkAction(createPortalLink, INVALIDATES.createPortalLink);
export const useSetPortalChannel = () => useAction(setPortalChannel, INVALIDATES.setPortalChannel);
export const useSilenceMember = () => useAction(silenceMember, INVALIDATES.silenceMember);
export const useRevokePortalSessions = () =>
  useAction(revokePortalSessions, INVALIDATES.revokePortalSessions);
export const useLinkDiscord = () => useAction(linkDiscord, INVALIDATES.linkDiscord);
export const useAddAlliance = () => useAction(addAlliance, INVALIDATES.addAlliance);
export const useSaveAiSettings = () => useAction(saveAiSettings, INVALIDATES.saveAiSettings);
export const useArchiveAlliance = () => useAction(archiveAlliance, INVALIDATES.archiveAlliance);
/** The page takes the answer of the server as it is (the people, marked from their answers). */
export function useMarkFromAnswers() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: markFromAnswers,
    onSuccess: (detail: OccurrenceDetail, vars: { occurrenceId: string }) => {
      client.setQueryData(keys.occurrence(vars.occurrenceId), detail);
      void invalidateGroups(client, INVALIDATES.markFromAnswers);
    },
  });
}

/** The toasts of an action: the panel's own title and text, then each note of the server as a warning. */
export function actionFeedback(title: string, text: string | undefined, result: ActionResult): void {
  feedback(title, text);
  for (const note of result.notes) feedback(note, undefined, 'warning');
}

/** A refused action: the message of the server (403, 422), the ref of a 500, or the network. */
export function actionFailed(err: unknown): void {
  feedback(errorText(err), undefined, 'error');
}
