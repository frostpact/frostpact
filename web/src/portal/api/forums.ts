import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { PortalForum, PortalForumPostDetail, PortalForumPostPage } from '@api/portal';
import { apiFetch } from '@shared/api/client';
import { forumPostsPath, type ForumFilters } from '@portal/lib/forums';
import { keys } from './keys';

const seg = encodeURIComponent;

/** A forum of the Chat. A 404 (not there, or not seen) is an answer: the page goes back to the Chat. */
export function useForum(forumId: string) {
  return useQuery({
    queryKey: keys.forumInfo(forumId),
    queryFn: ({ signal }) => apiFetch<PortalForum>(`/api/portal/forums/${seg(forumId)}`, { signal }),
    retry: false,
  });
}

/** The posts of a forum page after page; the list on screen stays while another filter loads. */
export function useForumPosts(forumId: string, filters: ForumFilters) {
  return useInfiniteQuery({
    queryKey: keys.forumPosts(forumId, filters),
    initialPageParam: null as string | null,
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam, signal }) =>
      apiFetch<PortalForumPostPage>(forumPostsPath(forumId, filters, pageParam), { signal }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

/** A post with its conversation; the server loads its older messages first when it has only the first one. */
export function useForumPost(forumId: string, postId: string) {
  return useQuery({
    queryKey: keys.forumPost(forumId, postId),
    queryFn: ({ signal }) =>
      apiFetch<PortalForumPostDetail>(`/api/portal/forums/${seg(forumId)}/posts/${seg(postId)}`, { signal }),
    retry: false,
  });
}
