import type { QueryClient } from '@tanstack/react-query';
import type {
  ActivityQuery,
  AiUsageQuery,
  AttendanceQuery,
  EventsQuery,
  MembersQuery,
  QueryGroup,
} from '@api/admin';

/**
 * The query keys of the staff area: the first element is the group that a stream event or a
 * change invalidates: me, overview and alliances; the members, the diplomats, the requests and the user
 * search; the events, the catalog, the occurrences and the attendance; the gift codes, the donations, the
 * activity and the settings.
 */
export const keys = {
  me: () => ['me'] as const,
  overview: (alliance: string | null) => ['overview', alliance] as const,
  alliances: () => ['alliances'] as const,
  members: (params: MembersQuery) => ['members', params] as const,
  member: (id: string) => ['member', id] as const,
  memberPortal: (id: string) => ['member', id, 'portal'] as const,
  diplomats: () => ['diplomats'] as const,
  requests: (alliance: string | null) => ['requests', alliance] as const,
  discordUsers: (q: string) => ['discord-users', q] as const,
  events: (params: EventsQuery) => ['events', params] as const,
  eventPresets: () => ['event-presets'] as const,
  event: (id: string) => ['event', id] as const,
  eventOccurrences: (id: string) => ['event', id, 'occurrences'] as const,
  occurrence: (id: string) => ['occurrence', id] as const,
  attendance: (params: AttendanceQuery) => ['attendance', params] as const,
  giftcodes: () => ['giftcodes'] as const,
  giftcode: (code: string) => ['giftcode', code] as const,
  donations: (month: string | null, tests: boolean) => ['donations', month, tests] as const,
  donationSettings: () => ['donation-settings'] as const,
  activity: (params: Omit<ActivityQuery, 'before'>) => ['activity', params] as const,
  settings: () => ['settings'] as const,
  portalChannels: () => ['portal-channels'] as const,
  aiSettings: () => ['ai-settings'] as const,
  aiUsage: (q: AiUsageQuery) => ['ai-usage', q] as const,
} satisfies Record<string, (...args: never[]) => readonly [QueryGroup, ...unknown[]]>;

/** Marks stale every query of the groups; the ones on screen are read again at once. */
export async function invalidateGroups(client: QueryClient, groups: readonly string[]): Promise<void> {
  const wanted = new Set(groups);
  await client.invalidateQueries({ predicate: (q) => wanted.has(String(q.queryKey[0])) });
}
