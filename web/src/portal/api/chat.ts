import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type {
  ChatMessageEvent,
  PortalLanguage,
  PortalMentionCandidate,
  PortalMessagePage,
  PortalTranslation,
  PortalUpload,
  SendMessageBody,
  SilenceMinutes,
} from '@api/portal';
import { apiFetch, apiUpload } from '@shared/api/client';
import { keys } from './keys';

const base = '/api/portal';
const seg = encodeURIComponent;

/** One page of messages, the newest before `before` (null: the newest of all). */
export const fetchMessagesPage = (channelId: string, before: string | null, signal?: AbortSignal) =>
  apiFetch<PortalMessagePage>(
    `${base}/channels/${seg(channelId)}/messages${before === null ? '' : `?before=${seg(before)}`}`,
    { signal },
  );

/** The page after this one is the one before its oldest message, while the server says there is more. */
export function nextMessagesPageParam(last: PortalMessagePage): string | undefined {
  return last.hasMore ? last.messages[0]?.id : undefined;
}

/** The conversation of a channel: the first page is the newest, `fetchNextPage` goes back in time. */
export function useMessages(channelId: string) {
  return useInfiniteQuery({
    queryKey: keys.messages(channelId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => fetchMessagesPage(channelId, pageParam, signal),
    getNextPageParam: nextMessagesPageParam,
  });
}

export const mentionsPath = (channelId: string, q: string) =>
  `${base}/channels/${seg(channelId)}/mentions?q=${seg(q)}`;

/** Who can be mentioned in the channel, for the text after the `@`. */
export function useMentions(channelId: string, q: string, enabled = true) {
  return useQuery({
    queryKey: keys.mentions(channelId, q),
    queryFn: ({ signal }) =>
      apiFetch<{ people: PortalMentionCandidate[] }>(mentionsPath(channelId, q), { signal }),
    select: (data) => data.people,
    enabled,
    staleTime: 30_000,
  });
}

export const sendMessage = (channelId: string, body: SendMessageBody) =>
  apiFetch<ChatMessageEvent>(`${base}/channels/${seg(channelId)}/messages`, { method: 'POST', body });

export const editMessage = (id: string, content: string) =>
  apiFetch<ChatMessageEvent>(`${base}/messages/${seg(id)}`, { method: 'PATCH', body: { content } });

export const deleteMessage = (id: string) =>
  apiFetch<void>(`${base}/messages/${seg(id)}`, { method: 'DELETE' });

/** Tries again a message that failed. */
export const retryMessage = (id: string) =>
  apiFetch<ChatMessageEvent>(`${base}/messages/${seg(id)}/retry`, { method: 'POST' });

/** An image for a message; the id goes in `uploadIds` of the send. */
export async function uploadImage(
  channelId: string,
  file: File,
  signal?: AbortSignal,
): Promise<PortalUpload> {
  const form = new FormData();
  form.append('file', file);
  form.append('channelId', channelId);
  const { upload } = await apiUpload<{ upload: PortalUpload }>(`${base}/uploads`, form, { signal });
  return upload;
}

export async function translateMessage(id: string, language: PortalLanguage): Promise<PortalTranslation> {
  const { translation } = await apiFetch<{ translation: PortalTranslation }>(
    `${base}/messages/${seg(id)}/translate`,
    { method: 'POST', body: { language } },
  );
  return translation;
}

export const markRead = (channelId: string, lastReadId: string) =>
  apiFetch<void>(`${base}/channels/${seg(channelId)}/read`, { method: 'PUT', body: { lastReadId } });

export const setMuted = (channelId: string, muted: boolean) =>
  apiFetch<void>(`${base}/channels/${seg(channelId)}/mute`, { method: 'PUT', body: { muted } });

/** Silence a person without Discord (`minutes: null` lifts it). */
export const silencePerson = (personId: string, minutes: SilenceMinutes | null, reason: string) =>
  apiFetch<{ until: string | null }>(`${base}/people/${seg(personId)}/silence`, {
    method: 'PUT',
    body: { minutes, reason },
  });

export type ChatChange = 'send' | 'retry' | 'edit' | 'delete' | 'markRead' | 'setMuted';

/** What each change reads again: the conversation for a message, the channels and the badge for read and mute. */
export function invalidateChatAfter(client: QueryClient, name: ChatChange, channelId: string) {
  // A read also reads the tickets again (the dot on More and the count of the list) and the forums (the counts of their
  // posts): a no-op unless they were loaded.
  const targets =
    name === 'markRead'
      ? [keys.channels(), keys.me(), keys.tickets(), keys.forums()]
      : name === 'setMuted'
        ? [keys.channels(), keys.me(), keys.forums()]
        : [keys.messages(channelId)];
  return Promise.all(targets.map((queryKey) => client.invalidateQueries({ queryKey })));
}

export function useSendMessage(channelId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: SendMessageBody) => sendMessage(channelId, body),
    onSettled: () => invalidateChatAfter(client, 'send', channelId),
  });
}

export function useEditMessage(channelId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; content: string }) => editMessage(input.id, input.content),
    onSettled: () => invalidateChatAfter(client, 'edit', channelId),
  });
}

export function useDeleteMessage(channelId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: deleteMessage,
    onSettled: () => invalidateChatAfter(client, 'delete', channelId),
  });
}

export function useRetryMessage(channelId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: retryMessage,
    onSettled: () => invalidateChatAfter(client, 'retry', channelId),
  });
}

export function useMarkRead(channelId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (lastReadId: string) => markRead(channelId, lastReadId),
    onSuccess: () => invalidateChatAfter(client, 'markRead', channelId),
  });
}

export function useSetMuted(channelId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (muted: boolean) => setMuted(channelId, muted),
    onSuccess: () => invalidateChatAfter(client, 'setMuted', channelId),
  });
}
