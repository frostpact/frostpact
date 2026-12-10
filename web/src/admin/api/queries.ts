import { keepPreviousData, QueryClient, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type {
  ActivityPage,
  ActivityQuery,
  AlliancesList,
  AttendanceMatrix,
  AttendanceQuery,
  DiplomatsPage,
  DiscordUsersList,
  DonationSettings,
  DonationsPage,
  EventDetail,
  EventPresetsList,
  EventsList,
  EventsQuery,
  GiftCodeDetail,
  GiftCodeList,
  GiftCodeStatus,
  AiSettingsInfo,
  AiUsageQuery,
  AiUsageReport,
  Me,
  MemberDetail,
  MemberPortal,
  PortalChannelsList,
  MembersPage,
  MembersQuery,
  OccurrenceDetail,
  OccurrencesPage,
  Overview,
  RequestsPage,
  SettingsInfo,
} from '@api/admin';
import { apiFetch, ApiError } from '@shared/api/client';
import { keys } from './keys';
import { rememberSession } from './session';
import { underBase } from '@shared/basePath';

/** The defaults: 30 s fresh, 5 min in memory, one retry only for a network error of a read. */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: true,
        retry: (count, err) => count < 1 && err instanceof ApiError && err.code === 'network',
      },
      mutations: { retry: false },
    },
  });
}

export function useMe() {
  return useQuery({
    queryKey: keys.me(),
    queryFn: async ({ signal }) => {
      const me = await apiFetch<Me>('/api/admin/me', { signal });
      rememberSession();
      return me;
    },
    staleTime: 5 * 60_000,
  });
}

export function useAlliances() {
  return useQuery({
    queryKey: keys.alliances(),
    queryFn: ({ signal }) => apiFetch<AlliancesList>('/api/admin/alliances', { signal }),
    select: (data) => data.alliances,
  });
}

export function useOverview(alliance: string | null) {
  return useQuery({
    queryKey: keys.overview(alliance),
    queryFn: ({ signal }) =>
      apiFetch<Overview>(
        alliance === null
          ? '/api/admin/overview'
          : `/api/admin/overview?alliance=${encodeURIComponent(alliance)}`,
        { signal },
      ),
  });
}

/** The order of the query strings of the members list and of its export. */
const MEMBERS_ORDER = ['alliance', 'status', 'q', 'filter', 'sort', 'dir'] as const;

/** The query string of the members list: only the parameters set, in a fixed order (the defaults are the server's). */
export function membersPath(params: MembersQuery): string {
  return withQuery('/api/admin/members', { ...params }, MEMBERS_ORDER);
}

/** The list keeps the previous rows on screen while a new filter or sort is read. */
export function useMembers(params: MembersQuery, opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: keys.members(params),
    queryFn: ({ signal }) => apiFetch<MembersPage>(membersPath(params), { signal }),
    placeholderData: keepPreviousData,
    enabled: opts.enabled ?? true,
  });
}

/** One member; null: no member open (the quick view of the list is closed). */
export function useMember(id: string | null) {
  return useQuery({
    queryKey: keys.member(id ?? ''),
    queryFn: ({ signal }) =>
      apiFetch<MemberDetail>(`/api/admin/members/${encodeURIComponent(id ?? '')}`, { signal }),
    enabled: id !== null,
  });
}

/** The portal of a member (devices, last use, the link not yet used); off when the portal module is off. */
export function useMemberPortal(id: string, enabled = true) {
  return useQuery({
    queryKey: keys.memberPortal(id),
    queryFn: ({ signal }) =>
      apiFetch<MemberPortal>(`/api/admin/members/${encodeURIComponent(id)}/portal`, { signal }),
    enabled,
  });
}

/**
 * The channels and forums of the server that can be linked to the portal chat, by category (Admins only). While the posts
 * of a forum load in the background the list is read again every 2 seconds, for its count.
 */
export function usePortalChannels() {
  return useQuery({
    queryKey: keys.portalChannels(),
    queryFn: ({ signal }) => apiFetch<PortalChannelsList>('/api/admin/portal/channels', { signal }),
    refetchInterval: (query) =>
      query.state.data?.groups.some((g) => g.channels.some((c) => c.loading !== null)) ? 2000 : false,
  });
}

/** Every Diplomat of the server, for all the staff; `assign` says whether this staff member may change them. */
export function useDiplomats() {
  return useQuery({
    queryKey: keys.diplomats(),
    queryFn: ({ signal }) => apiFetch<DiplomatsPage>('/api/admin/diplomats', { signal }),
  });
}

export function useRequests(alliance: string | null) {
  return useQuery({
    queryKey: keys.requests(alliance),
    queryFn: ({ signal }) =>
      apiFetch<RequestsPage>(
        alliance === null
          ? '/api/admin/requests'
          : `/api/admin/requests?alliance=${encodeURIComponent(alliance)}`,
        { signal },
      ),
  });
}

/** The user search, from 2 characters (the rule of the server); the search is limited to 30 a minute. */
export function useDiscordUsers(q: string) {
  const query = q.trim();
  return useQuery({
    queryKey: keys.discordUsers(query),
    queryFn: ({ signal }) =>
      apiFetch<DiscordUsersList>(`/api/admin/discord-users?q=${encodeURIComponent(query)}`, { signal }),
    enabled: query.length >= 2,
    placeholderData: keepPreviousData,
    select: (data) => data.users,
  });
}

/** A query string with only the parameters set, in a fixed order (the defaults are the server's). */
function withQuery(
  path: string,
  params: Record<string, string | undefined>,
  order: readonly string[],
): string {
  const search = new URLSearchParams();
  for (const key of order) {
    const value = params[key];
    if (value !== undefined && value !== '') search.set(key, value);
  }
  const query = search.toString();
  return query === '' ? path : `${path}?${query}`;
}

export const eventsPath = (params: EventsQuery) =>
  withQuery('/api/admin/events', { ...params }, ['alliance', 'status']);
export const attendancePath = (params: AttendanceQuery) =>
  withQuery('/api/admin/attendance', { ...params }, ['alliance', 'event', 'period']);

/** The members list as CSV, with the filters and the order of the page (the browser downloads it). */
export const membersExportPath = (params: MembersQuery) =>
  underBase(withQuery('/api/admin/exports/members.csv', { ...params }, MEMBERS_ORDER));
/** The matrix as CSV, with the period, the event and the rank filter of the page. */
export const attendanceExportPath = (params: AttendanceQuery & { rank?: string }) =>
  underBase(
    withQuery('/api/admin/exports/attendance.csv', { ...params }, ['alliance', 'event', 'period', 'rank']),
  );
export const activityPath = (params: ActivityQuery) =>
  withQuery(
    '/api/admin/activity',
    { ...params, limit: params.limit === undefined ? undefined : String(params.limit) },
    ['group', 'actor', 'q', 'before', 'limit'],
  );

/** AI usage of a period: the days and the feature, in a fixed order. */
export const aiUsagePath = (q: AiUsageQuery) =>
  withQuery('/api/admin/ai/usage', { ...q }, ['from', 'to', 'feature']);
/** The calls of the same period as CSV (the browser downloads it). */
export const aiUsageExportPath = (q: AiUsageQuery) =>
  underBase(withQuery('/api/admin/ai/usage.csv', { ...q }, ['from', 'to', 'feature']));

/** AI usage; the previous period stays on screen while another one loads. */
export function useAiUsage(q: AiUsageQuery) {
  return useQuery({
    queryKey: keys.aiUsage(q),
    queryFn: ({ signal }) => apiFetch<AiUsageReport>(aiUsagePath(q), { signal }),
    placeholderData: keepPreviousData,
  });
}

/** The events in scope and the state events; the cards keep their place while a filter is read. */
export function useEvents(params: EventsQuery) {
  return useQuery({
    queryKey: keys.events(params),
    queryFn: ({ signal }) => apiFetch<EventsList>(eventsPath(params), { signal }),
    placeholderData: keepPreviousData,
    select: (data) => data.events,
  });
}

/** The catalog is read at the bot's start, it does not change while the panel is open. */
export function useEventPresets() {
  return useQuery({
    queryKey: keys.eventPresets(),
    queryFn: ({ signal }) => apiFetch<EventPresetsList>('/api/admin/event-presets', { signal }),
    staleTime: Infinity,
    select: (data) => data.presets,
  });
}

/** The event route; null: no event open. */
export function useEvent(id: string | null) {
  return useQuery({
    queryKey: keys.event(id ?? ''),
    queryFn: ({ signal }) =>
      apiFetch<EventDetail>(`/api/admin/events/${encodeURIComponent(id ?? '')}`, { signal }),
    enabled: id !== null,
  });
}

/** The occurrences of an event before `before` (all when null), 20 a page, read only when the page asks. */
export function useEventOccurrences(id: string, before: string | null, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: [...keys.eventOccurrences(id), before] as const,
    queryFn: ({ signal, pageParam }) =>
      apiFetch<OccurrencesPage>(
        withQuery(
          `/api/admin/events/${encodeURIComponent(id)}/occurrences`,
          { before: pageParam ?? undefined },
          ['before'],
        ),
        { signal },
      ),
    initialPageParam: before,
    getNextPageParam: (last) => last.next,
    enabled,
  });
}

/** One occurrence with its people; the marks change it at once (useMarkAttendance). */
export function useOccurrence(id: string) {
  return useQuery({
    queryKey: keys.occurrence(id),
    queryFn: ({ signal }) =>
      apiFetch<OccurrenceDetail>(`/api/admin/occurrences/${encodeURIComponent(id)}`, { signal }),
  });
}

/** The matrix keeps the previous one on screen while another period or event is read. */
export function useAttendance(params: AttendanceQuery) {
  return useQuery({
    queryKey: keys.attendance(params),
    queryFn: ({ signal }) => apiFetch<AttendanceMatrix>(attendancePath(params), { signal }),
    placeholderData: keepPreviousData,
  });
}

/** A code being checked or redeemed changes without a log row (no stream event): the page asks again every 5 s. */
const MOVING: readonly GiftCodeStatus[] = ['validating', 'active'];
export const GIFT_CODES_REFRESH_MS = 5_000;
/** Without GIFTCODE_SIGN_KEY (redeem false) a code stays `validating` for good and nothing moves. */
export const giftCodesMoving = (codes: readonly { status: GiftCodeStatus }[], redeem = true) =>
  redeem && codes.some((c) => MOVING.includes(c.status));

/** Every code, with the results of the accounts in scope. */
export function useGiftCodes(redeem = true) {
  return useQuery({
    queryKey: keys.giftcodes(),
    queryFn: ({ signal }) => apiFetch<GiftCodeList>('/api/admin/giftcodes', { signal }),
    refetchInterval: (query) =>
      query.state.data && giftCodesMoving(query.state.data.codes, redeem) ? GIFT_CODES_REFRESH_MS : false,
  });
}

/** One code and the results of the accounts in scope. */
export function useGiftCode(code: string, redeem = true) {
  return useQuery({
    queryKey: keys.giftcode(code),
    queryFn: ({ signal }) =>
      apiFetch<GiftCodeDetail>(`/api/admin/giftcodes/${encodeURIComponent(code)}`, { signal }),
    refetchInterval: (query) =>
      query.state.data && giftCodesMoving([query.state.data.code], redeem) ? GIFT_CODES_REFRESH_MS : false,
  });
}

/** The payments route (Admins): the payments of a month (null: the current one, the server's clock), tests on request. */
export function useDonations(month: string | null, tests: boolean) {
  return useQuery({
    queryKey: keys.donations(month, tests),
    queryFn: ({ signal }) =>
      apiFetch<DonationsPage>(
        withQuery('/api/admin/donations', { month: month ?? undefined, tests: tests ? '1' : undefined }, [
          'month',
          'tests',
        ]),
        { signal },
      ),
    placeholderData: keepPreviousData,
  });
}

/** The donation settings (Admins): the #donations panel. */
export function useDonationSettings() {
  return useQuery({
    queryKey: keys.donationSettings(),
    queryFn: ({ signal }) => apiFetch<DonationSettings>('/api/admin/donations/settings', { signal }),
  });
}

/** The log a page at a time (40 rows), the next page from the cursor of the one before. */
export function useActivity(params: Omit<ActivityQuery, 'before'>) {
  return useInfiniteQuery({
    queryKey: keys.activity(params),
    queryFn: ({ signal, pageParam }) =>
      apiFetch<ActivityPage>(activityPath({ ...params, before: pageParam ?? undefined }), { signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    placeholderData: keepPreviousData,
  });
}

/** The limits of the bot, the catalog and who can do what; they change only with a new release. */
export function useSettings() {
  return useQuery({
    queryKey: keys.settings(),
    queryFn: ({ signal }) => apiFetch<SettingsInfo>('/api/admin/settings', { signal }),
    staleTime: Infinity,
  });
}

/** Settings → AI: the models and each AI feature that is on. */
export function useAiSettings() {
  return useQuery({
    queryKey: keys.aiSettings(),
    queryFn: ({ signal }) => apiFetch<AiSettingsInfo>('/api/admin/ai/settings', { signal }),
  });
}
