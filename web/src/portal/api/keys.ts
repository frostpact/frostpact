import type { ForumFilters } from '@portal/lib/forums';
import type { SuggestionFilters } from '@portal/lib/suggestions';

/** The query keys of the portal; the first element is the group a change invalidates. */
export const keys = {
  me: () => ['portal', 'me'] as const,
  alliances: () => ['portal', 'alliances'] as const,
  profile: () => ['portal', 'profile'] as const,
  giftcodes: () => ['portal', 'giftcodes'] as const,
  devices: () => ['portal', 'devices'] as const,
  linkRequest: () => ['portal', 'link-request'] as const,
  /** Everything of the chat: a `chat` invalidation reads the channels and the open conversation again. */
  chat: () => ['portal', 'chat'] as const,
  channels: () => ['portal', 'chat', 'channels'] as const,
  messages: (channelId: string) => ['portal', 'chat', 'messages', channelId] as const,
  /** Everything of the tickets: a `tickets` invalidation reads the list and the open ticket again. */
  tickets: () => ['portal', 'tickets'] as const,
  ticketList: () => ['portal', 'tickets', 'list'] as const,
  ticket: (id: string) => ['portal', 'tickets', 'one', id] as const,
  suggestions: () => ['portal', 'suggestions'] as const,
  suggestionList: (filters: SuggestionFilters) => ['portal', 'suggestions', 'list', filters] as const,
  suggestion: (id: string) => ['portal', 'suggestions', 'one', id] as const,
  donations: () => ['portal', 'donations'] as const,
  people: (q: string) => ['portal', 'people', q] as const,
  events: () => ['portal', 'events'] as const,
  notifications: () => ['portal', 'notifications'] as const,
  calendar: () => ['portal', 'calendar'] as const,
  pushKey: () => ['portal', 'push-key'] as const,
  mentions: (channelId: string, q: string) => ['portal', 'chat', 'mentions', channelId, q] as const,
  /** The forums, under the chat: an invalidation of `chat` reads them again; `forum(id)` reads one with its posts. */
  forums: () => ['portal', 'chat', 'forum'] as const,
  forum: (forumId: string) => ['portal', 'chat', 'forum', forumId] as const,
  forumInfo: (forumId: string) => ['portal', 'chat', 'forum', forumId, 'info'] as const,
  forumPosts: (forumId: string, filters: ForumFilters) =>
    ['portal', 'chat', 'forum', forumId, 'posts', filters] as const,
  forumPost: (forumId: string, postId: string) =>
    ['portal', 'chat', 'forum', forumId, 'post', postId] as const,
  writingDraft: (id: string) => ['portal', 'writing', 'draft', id] as const,
};
