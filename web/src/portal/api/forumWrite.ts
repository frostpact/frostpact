import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ChangePostBody, CreatePostBody, CreatedPost } from '@api/portal';
import { apiFetch } from '@shared/api/client';
import { keys } from './keys';

const base = '/api/portal';
const seg = encodeURIComponent;

/** After a change of a post or a forum: the forum (its info, its posts, its post pages) and the list of the Chat. */
function refresh(client: ReturnType<typeof useQueryClient>, forumId: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: keys.forum(forumId) }),
    client.invalidateQueries({ queryKey: keys.channels() }),
  ]);
}

export function useCreatePost(forumId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreatePostBody) =>
      apiFetch<CreatedPost>(`${base}/forums/${seg(forumId)}/posts`, { method: 'POST', body }),
    onSuccess: () => refresh(client, forumId),
  });
}

export function useChangePost(forumId: string, postId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: ChangePostBody) =>
      apiFetch<void>(`${base}/forums/${seg(forumId)}/posts/${seg(postId)}`, { method: 'PATCH', body }),
    onSettled: () => refresh(client, forumId),
  });
}

/** Deletes a post (the moderators); the post to delete is the argument, so one hook serves a whole list. */
export function useDeletePost(forumId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (postId: string) =>
      apiFetch<void>(`${base}/forums/${seg(forumId)}/posts/${seg(postId)}`, { method: 'DELETE' }),
    onSettled: () => refresh(client, forumId),
  });
}

/** Follows a post (every message) or a forum (every new post); `forumId` is the forum read again after. */
export function useSetFollowed(channelId: string, forumId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (followed: boolean) =>
      apiFetch<void>(`${base}/channels/${seg(channelId)}/follow`, { method: 'PUT', body: { followed } }),
    onSettled: () => refresh(client, forumId),
  });
}
