// Types of the staff area shared with web/: only types, no values, no imports of the
// bot except the other file of types. web/ imports this file with `import type` through the alias @api/admin.
import type { ActionResult, Id, ISO, PersonRef, Verdict } from '../../../core/web/apiTypes.ts';

export type Rank = 'R1' | 'R2' | 'R3' | 'R4' | 'R5';
export type StaffRole = 'admin' | 'R5' | 'R4';
export interface Alliance {
  id: Id;
  tag: string;
  name: string;
  kind: 'main' | 'sister' | 'academy';
  state: number;
  status: 'active' | 'archived';
  createdAt: ISO;
  approvedMembers: number | null;
  /** The approved members by rank, for the Admins (Alliances page); null for R4/R5. */
  ranks: Record<Rank, number> | null;
}
export interface Me {
  /** Who signed in: a Discord user (`id` the snowflake) or a member of the portal (`id` the uuid). */
  subject: { kind: 'discord' | 'portal_member'; id: Id };
  /** The name shown: the Discord display name, or the main nickname of a member of the portal without Discord. */
  discordName: string;
  /** The Discord username; null for a member of the portal without Discord. */
  username: string | null;
  role: StaffRole;
  /** The identity (uuid) of the staff member's registration, when they have one. */
  memberId: Id | null;
  alliance: Alliance | null;
  scope: { all: boolean; allianceIds: Id[] };
  capabilities: {
    addMembers: boolean;
    assignableRanks: Record<Id, Rank[]>;
    assignDiplomat: Verdict;
    manageStateEvents: Verdict;
    addGiftCodes: Verdict;
    pauseQueue: Verdict;
    seeDonations: boolean;
    manageAlliances: boolean;
  };
  modules: {
    events: boolean;
    giftcodes: boolean;
    /** Automatic gift code redemption runs (GIFTCODE_SIGN_KEY): otherwise new codes are only posted. */
    giftcodeRedeem: boolean;
    donations: boolean;
    portal: boolean;
    chat: boolean;
    /** An AI feature is on (translate): Settings → AI and AI usage, for the Admins. */
    ai: boolean;
  };
  /** The chat of the portal, for the link in the panel; null when the portal or the chat (the bridge module) is off. */
  portalChatUrl: string | null;
  /** When the session ends; null when a hosting platform signs in the staff. */
  sessionExpiresAt: ISO | null;
}
export type MemberStatus = 'pending' | 'approved' | 'rejected' | 'left';
export interface Member {
  /** The uuid of the identity: the id of the member in every path and field of the API. */
  id: Id;
  /** The snowflake; null for a member without Discord (a portal member). */
  discordUserId: Id | null;
  discordName: string;
  inServer: boolean;
  allianceId: Id;
  rank: Rank;
  status: MemberStatus;
  hasReviewCard: boolean;
  requestedAt: ISO;
  approvedBy: PersonRef | null;
  approvedAt: ISO | null;
  rejectedReason: string | null;
  rejectedAt: ISO | null;
  previouslyApproved: boolean;
  diplomat: boolean;
}
export interface PlayerAccount {
  fid: string;
  kind: 'main' | 'farm';
  nickname: string;
  furnaceLevel: number | null;
  state: number | null;
  dataSource: 'whiteoutstats' | 'manual';
  ingameAllianceTag: string | null;
  ingameRank: string | null;
  allianceMismatchDays: number;
  lastSyncedAt: ISO | null;
  giftcodesEnabled: boolean;
}
export type AttendanceState =
  'present' | 'absent' | 'going' | 'maybe' | 'notgoing' | 'noanswer' | 'notmember';
export interface AttendanceDot {
  occurrenceId: Id;
  eventId: Id;
  eventName: string;
  startsAt: ISO;
  state: AttendanceState;
}
/** `detail`: the in-game tag (mismatch), the state (other_state), the hours (waiting), the ISO time (left). */
export interface MemberAlert {
  kind: 'mismatch' | 'other_state' | 'left' | 'waiting' | 'manual' | 'returning' | 'giftcodes_off';
  detail?: string;
}
export interface MemberActions {
  rank: Verdict;
  rankOptions: Rank[];
  transfer: Verdict;
  transferTo: Id[];
  remove: Verdict;
  diplomat: Verdict;
}
export interface MemberRow {
  member: Member;
  nickname: string;
  main: PlayerAccount | null;
  farms: PlayerAccount[];
  giftOn: number;
  giftTotal: number;
  last: AttendanceDot[];
  rate30: number | null;
  alerts: MemberAlert[];
  attention: boolean;
  actions: MemberActions;
}
export type MemberPill = 'all' | Rank | 'attention' | 'giftoff' | 'farms' | 'manual' | 'returning';
export interface MembersPage {
  rows: MemberRow[];
  counts: Record<MemberPill, number>;
  summary: {
    approved: number;
    attention: number;
    giftOff: number;
    avgRate30: number | null;
    lastSyncAt: ISO | null;
  };
}
export interface MemberDetail {
  row: MemberRow;
  flags: string[];
  leftAt: ISO | null;
  attendance: { dots: AttendanceDot[]; rate30: number | null; rate8w: number | null };
  giftCodes: { code: string; fid: string; status: RedemptionStatus; updatedAt: ISO }[] | null;
  activity: ActivityEntry[] | null;
}
/** A user of the server, by the snowflake. */
export interface DiscordUser {
  id: Id;
  discordName: string;
  username: string;
  memberStatus: MemberStatus | null;
}
/** `dm`: the private message the player gets on Confirm, as plain text. */
export type AddPreview =
  | {
      kind: 'found';
      sessionId: string;
      /** The snowflake; null for a player without Discord (the portal). */
      userId: Id | null;
      allianceTag: string;
      rank: Rank;
      flags: string[];
      /** The private message of Confirm; null for a player without Discord. */
      dm: string | null;
      player: {
        fid: string;
        nickname: string;
        furnaceLevel: number | null;
        state: number | null;
        allianceTag: string | null;
        allianceRank: string | null;
      };
    }
  | {
      kind: 'manual';
      sessionId: string;
      userId: Id | null;
      allianceTag: string;
      rank: Rank;
      flags: string[];
      dm: string | null;
      nickname: string;
      furnaceLevel: number | null;
    }
  | { kind: 'missing'; sessionId: string; fid: string; reason: 'not_found' | 'unavailable' };
export interface AddResult extends ActionResult {
  /** The identity (uuid) of the member added. */
  memberId: Id;
  allianceTag: string;
  rank: Rank;
  /** The personal link of a player added without Discord (shown once, never kept); null otherwise. */
  portalLink: PortalLinkResult | null;
}
/** A personal link to the portal; the code is in the url, shown once. */
export interface PortalLinkResult {
  url: string;
  expiresAt: ISO;
}
/** The portal of a member. */
export interface MemberPortal {
  hasDiscord: boolean;
  devices: { device: string; createdAt: ISO; lastSeenAt: ISO }[];
  lastSeenAt: ISO | null;
  /** The link not yet used, without its code. */
  link: { expiresAt: ISO } | null;
  /** Whether the viewer may create a sign-in link for this member (canActOnMember, as the personal link route decides it). */
  canLink: boolean;
  /** The silence on a member without Discord, or null. */
  silence: { until: ISO; reason: string } | null;
  /** Whether the viewer may silence this member: the permission, and the member has no Discord. */
  canSilence: boolean;
}
/** A channel the Admin can link to the portal chat. Never carries the webhook. */
export interface PortalChannelOption {
  id: Id;
  name: string;
  kind: 'text' | 'announcement' | 'forum' | 'media';
  linked: boolean;
  linkedAt: ISO | null;
  /** The bot has View Channel, Manage Webhooks and Read Message History here. */
  botCanLink: boolean;
  /** The forum of #suggestions: in the portal through the Suggestions page, never linked here. */
  suggestions: boolean;
  /** The posts of a forum loading in the background after its link; null otherwise. */
  loading: { done: number; total: number } | null;
}
export interface PortalChannelGroup {
  category: { id: Id; name: string } | null;
  channels: PortalChannelOption[];
}
export interface PortalChannelsList {
  groups: PortalChannelGroup[];
}
export interface RequestRow {
  member: Member;
  account: PlayerAccount | null;
  flags: string[];
  waitingHours: number;
  ranks: Rank[];
  suggested: Rank;
  review: Verdict;
}
export interface RequestsPage {
  requests: RequestRow[];
  decisions: ActivityEntry[];
}
/**
 * A user with the Diplomat role, member or not, by the snowflake (`id`); `alliance` only for an approved
 * member.
 */
export interface DiplomatRow {
  id: Id;
  discordName: string;
  username: string;
  memberStatus: MemberStatus | null;
  alliance: { id: Id; tag: string } | null;
}
export interface DiplomatsPage {
  diplomats: DiplomatRow[];
  assign: Verdict;
}
export type Recurrence =
  { kind: 'once' } | { kind: 'every_n_days'; days: number } | { kind: 'weekly'; weekdays: number[] };
export interface AllianceEvent {
  id: Id;
  allianceId: Id | null;
  presetKey: string | null;
  name: string;
  emoji: string;
  recurrence: Recurrence;
  anchorAt: ISO;
  durationMinutes: number;
  reminderOffsets: number[];
  postAheadHours: number;
  mentionRole: boolean;
  rsvpOptions: string[];
  channelName: string;
  status: 'active' | 'paused';
  createdBy: PersonRef;
  createdAt: ISO;
}
/** id null and status 'projected': a future date computed from the recurrence, not yet a row of the bot. */
export interface Occurrence {
  id: Id | null;
  eventId: Id;
  startsAt: ISO;
  status: 'scheduled' | 'posted' | 'done' | 'skipped' | 'projected';
  options: string[];
}
export type AnswerKind = 'going' | 'maybe' | 'notgoing' | 'noanswer';
export type AnswerCounts = Record<AnswerKind, number>;
/**
 * `ended`: how many occurrences of the event took place. `stalled` (both
 * types): an active repeating event with no occurrence queued, which the bot will not
 * announce again; an edit saved as it is makes the next one.
 */
export interface EventListItem {
  event: AllianceEvent;
  alliance: Alliance | null;
  next: Occurrence | null;
  nextCounts: AnswerCounts | null;
  upcoming: Occurrence[];
  manage: Verdict;
  stalled: boolean;
}
export interface EventDetail {
  event: AllianceEvent;
  alliance: Alliance | null;
  upcoming: Occurrence[];
  recent: { occurrence: Occurrence; counts: AnswerCounts; marked: boolean; present: number }[];
  ended: number;
  manage: Verdict;
  stalled: boolean;
}
export interface EventPresetView {
  key: string | null;
  name: string;
  emoji: string;
  description: string;
  scope: 'alliance' | 'state';
  recurrence: Recurrence | { kind: 'weekly'; weekdays: null };
  durationMinutes: number;
  reminderOffsets: number[];
  postAheadHours: number;
  rsvpOptions: string[];
}
export interface EventFields {
  name: string;
  emoji: string;
  durationMinutes: number;
  reminderOffsets: number[];
  postAheadHours: number;
  mentionRole: boolean;
  rsvpOptions: string[];
}
export interface EventCreateBody extends EventFields {
  allianceId: Id | null;
  presetKey: string | null;
  startsAt: ISO;
  recurrence: Recurrence;
}
export interface EventUpdateBody extends EventFields {
  schedule: { startsAt: ISO; recurrence: Recurrence } | null;
}
export interface EventSaveResult extends ActionResult {
  event: AllianceEvent;
  announcedKept: Occurrence | null;
}
export interface PersonRow {
  memberId: Id;
  nickname: string;
  discordName: string;
  rank: Rank;
  option: string | null;
  answer: AnswerKind;
  attendance: AttendanceState;
  mark: { present: boolean; markedBy: PersonRef; markedAt: ISO } | null;
}
export interface OccurrenceDetail {
  event: AllianceEvent;
  occurrence: Occurrence;
  postAt: ISO;
  /** Closed, or announced and past its end, by the clock of the server (the closing comes 30 minutes later). */
  ended: boolean;
  people: PersonRow[];
  counts: AnswerCounts;
  present: number;
  absent: number;
  unmarked: number;
  marked: boolean;
  markable: Verdict;
}
export type AttendanceCell = AttendanceState | 'cancelled' | 'na';
export interface AttendanceColumn {
  key: string;
  occurrence: Occurrence;
  eventId: Id;
  eventName: string;
  emoji: string;
  ended: boolean;
  cancelled: boolean;
  upcoming: boolean;
  marked: boolean;
  markable: Verdict;
}
export interface AttendanceRow {
  memberId: Id;
  nickname: string;
  rank: Rank;
  allianceId: Id;
  rate: number | null;
  attended: number;
  counted: number;
  joinedMidPeriod: boolean;
  cells: AttendanceCell[];
}
export interface AttendanceMatrix {
  period: '4w' | '8w';
  columns: AttendanceColumn[];
  rows: AttendanceRow[];
  kpis: { avgRate: number | null; perfect: number; low: number; unmarkedEnded: number };
}
export type GiftCodeStatus = 'validating' | 'active' | 'completed' | 'invalid' | 'expired' | 'used_up';
export type RedemptionStatus = 'pending' | 'success' | 'already_claimed' | 'failed' | 'skipped';
export type RedemptionCounts = Record<RedemptionStatus, number> & { total: number };
export interface GiftCode {
  code: string;
  source: 'auto' | 'manual';
  addedBy: PersonRef | null;
  status: GiftCodeStatus;
  firstSeenAt: ISO;
  validatedAt: ISO | null;
  counts: RedemptionCounts;
  hidden: number;
}
export interface GiftCodeQueue {
  paused: boolean;
  pausedAt: ISO | null;
  pausedReason: string | null;
  sourceFailures: number;
  nextSourceReadAt: ISO | null;
}
export interface GiftCodeList {
  codes: GiftCode[];
  queue: GiftCodeQueue;
  scopeTag: string | null;
}
export interface RedemptionRow {
  fid: string;
  accountKind: 'main' | 'farm';
  nickname: string;
  memberId: Id;
  memberName: string;
  allianceId: Id;
  status: RedemptionStatus;
  attempts: number;
  lastError: string | null;
  updatedAt: ISO;
}
export interface GiftCodeDetail {
  code: GiftCode;
  redemptions: RedemptionRow[];
  queue: GiftCodeQueue;
}
export interface AddCodeResult extends ActionResult {
  added: boolean;
  code: GiftCode;
  paused: boolean;
}
export interface Donation {
  id: Id;
  type: 'Donation' | 'Subscription' | 'Shop Order' | 'Commission';
  isPublic: boolean;
  fromName: string | null;
  message: string | null;
  amount: number;
  currency: string;
  tierName: string | null;
  isSubscriptionPayment: boolean;
  isFirstSubscriptionPayment: boolean;
  isTest: boolean;
  kofiAt: ISO;
  /** When it was posted on Discord (#supporters, a test in #bot-log); null when it was not (renewal, shop, sale). */
  announcedAt: ISO | null;
  coffees: number | null;
}
/** `supporters` and `coffees`: the payments that count toward the goal, as the bot counts them. */
export interface DonationMonth {
  month: string;
  goal: { amount: number; currency: string } | null;
  total: number;
  percent: number | null;
  coffeePrice: number | null;
  supporters: number;
  coffees: number;
}
export interface DonationsPage {
  month: DonationMonth;
  previous: DonationMonth;
  rows: Donation[];
}
export interface DonationSettings {
  description: string;
  monthlyCosts: string;
  links: { label: string; url: string }[];
  monthlyGoal: string;
  coffeePrice: string;
  kofiWebhookPath: string;
  lastDonationAt: ISO | null;
}
export type ActivityGroup = 'members' | 'events' | 'giftcodes' | 'donations' | 'alliances' | 'system';
export interface ActivityEntry {
  id: Id;
  at: ISO;
  actor: PersonRef;
  action: string;
  targetText: string;
  targetMemberId: Id | null;
  allianceId: Id | null;
  details: Record<string, string | number | boolean>;
  via: 'discord' | 'panel' | 'portal';
}
export interface ActivityPage {
  entries: ActivityEntry[];
  next: string | null;
  counts: Record<ActivityGroup | 'all', number>;
  actors: PersonRef[];
}
export interface Overview {
  kpis: {
    approved: number;
    newThisWeek: number;
    pending: number;
    oldestWaitingHours: number | null;
    avgRate30: number | null;
    redeemedThisMonth: number | null;
  };
  attention: { member: Member; nickname: string; allianceId: Id; alerts: MemberAlert[] }[];
  nextEvents: { event: AllianceEvent; occurrence: Occurrence; counts: AnswerCounts; linked: boolean }[];
  latestGiftCode: { code: GiftCode; previous: { code: string; redeemed: number }[] } | null;
  leaders: { top: LeaderItem[]; low: LeaderItem[] };
  activity: ActivityEntry[] | null;
  /** The stalled series the staff member can fix: Needs attention lists them. */
  stalledEvents: { id: Id; name: string; emoji: string; allianceId: Id | null }[];
}
/** One rule of "Who can do what" (Settings): computed by the server with the rules of core/permissions.ts. */
export interface PermissionRow {
  action: string;
  note: string | null;
  cells: Record<StaffRole, boolean | string>;
}
export interface SettingsInfo {
  limits: {
    pollEveryMin: number;
    maxNewCodesPerPoll: number;
    maxAttempts: number;
    backfillDays: number;
    maxReminders: number;
    maxOptions: number;
    closeAfterMin: number;
    maxFarmAccounts: number;
  };
  presets: EventPresetView[];
  /** The table of Settings, from the rules of the bot. */
  permissions: PermissionRow[];
}
export interface LeaderItem {
  memberId: Id;
  nickname: string;
  rate: number;
  eligible: number;
  dots: AttendanceDot[];
}

// AI settings and AI usage (Admins only).

export type AiFeature = 'translate' | 'writing';
export type AiEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
/** How a request to the model ended: answered (also from the cache of the translations), by a fallback model, refused, cut, not the expected answer, stopped by the budget or the hourly limit, failed. */
export type AiOutcome =
  'ok' | 'refused' | 'fallback' | 'truncated' | 'invalid' | 'budget' | 'rate_limited' | 'error';
export interface AiModelView {
  id: string;
  name: string;
  /** US dollars per million tokens. */
  prices: { input: number; output: number; cacheWrite: number; cacheRead: number };
  efforts: AiEffort[];
  /** The effort the API uses when a request sends none. */
  defaultEffort: AiEffort;
  /** Asks Anthropic for another model when it refuses (Sonnet and Opus). */
  serverFallback: boolean;
}
/** A setting: what the feature uses, the value of the environment and the one saved in the panel (null: none). */
export interface AiSettingValue<T> {
  value: T;
  env: T;
  saved: T | null;
}
export interface AiFeatureSettingsView {
  feature: AiFeature;
  model: AiSettingValue<string>;
  effort: AiSettingValue<AiEffort>;
  /** The efforts the feature accepts; the panel offers the ones the model has too. */
  efforts: AiEffort[];
  monthlyBudgetUsd: AiSettingValue<number>;
  userLimitPerHour: AiSettingValue<number>;
  /** The tokens of a typical request: the estimate from the prices. */
  typicalTokens: { input: number; output: number };
  /** This month (UTC): the spending, the requests the model answered and their average cost (null without any). */
  month: { spentUsd: number; answered: number; avgCostUsd: number | null };
  updatedBy: PersonRef | null;
  updatedAt: ISO | null;
}
export interface AiSettingsInfo {
  models: AiModelView[];
  /** The AI features turned on. */
  features: AiFeatureSettingsView[];
  /** The credits of the writing help; null when the installation has no platform credits. */
  credits: AiCreditsView | null;
}
/** The credits as the local database holds them. */
export interface AiCreditsView {
  balance: number;
  /** Taken by uses in progress (already out of the balance). */
  reserved: number;
  /** Spent and not sent to the platform yet. */
  unsent: number;
  syncedAt: ISO | null;
}
/** A save of Settings → AI: every field, null for the value of the environment. */
export interface AiSettingsBody {
  feature: AiFeature;
  model: string | null;
  effort: AiEffort | null;
  monthlyBudgetUsd: number | null;
  userLimitPerHour: number | null;
}
/** The period of AI usage: the days from `from` to `to` (UTC, both included); the last 30 by default. */
export interface AiUsageQuery {
  from?: string;
  to?: string;
  feature?: AiFeature;
}
/** A feature in the current month (UTC), and the month before. */
export interface AiUsageTile {
  feature: AiFeature;
  /** "2026-12". */
  month: string;
  spentUsd: number;
  /** Null for a feature that is off now (its rows stay). */
  budgetUsd: number | null;
  requests: number;
  answered: number;
  avgCostUsd: number | null;
  /** The share of the input tokens read from the prompt cache, 0–1; null without input. */
  cacheReadShare: number | null;
  previous: { spentUsd: number; requests: number };
}
/** A bar of the spending: a day, or a week from Monday. */
export interface AiSpendPoint {
  start: string;
  translate: number;
  writing: number;
}
/** A bar of the requests: answered (also from the cache), by a fallback model, stopped by budget or limit, failed. */
export interface AiOutcomePoint {
  start: string;
  answered: number;
  fallback: number;
  limited: number;
  failed: number;
}
export interface AiModelSpend {
  model: string;
  name: string;
  costUsd: number;
  calls: number;
}
export interface AiSpread {
  avg: number | null;
  median: number | null;
  p90: number | null;
}
/** The requests that reached the model, by feature and by the model the settings asked for. */
export interface AiStatRow {
  feature: AiFeature;
  model: string;
  name: string;
  calls: number;
  answered: number;
  costUsd: number;
  tokens: number;
  cost: AiSpread;
  tokensPerCall: AiSpread;
  durationMs: AiSpread;
  refusedShare: number | null;
  fallbackShare: number | null;
  errorShare: number | null;
}
export interface AiTranslateStats {
  /** The most asked pairs of languages, at most 10. */
  pairs: { source: string; target: string; count: number }[];
  /** The share of the answered translations served from the cache of the translations. */
  cachedShare: number | null;
}
export interface AiWritingStats {
  drafts: number;
  published: number;
  publishedShare: number | null;
  avgQuestions: number | null;
  /** Drafts asked from the portal and with /draft on Discord. */
  portal: number;
  discord: number;
}
export interface AiUsageReport {
  from: string;
  to: string;
  feature: AiFeature | null;
  bucket: 'day' | 'week';
  tiles: AiUsageTile[];
  spend: AiSpendPoint[];
  outcomes: AiOutcomePoint[];
  models: AiModelSpend[];
  stats: AiStatRow[];
  /** Null when the period is of another feature, or the translations are off and have no rows. */
  translate: AiTranslateStats | null;
  writing: AiWritingStats | null;
  /** The 10 people who spent most in the period. */
  people: { person: PersonRef; requests: number; costUsd: number }[];
}

// What the panel needs beyond the types above.

/** The first element of every query key on the web: what a stream event or a change invalidates. */
export type QueryGroup =
  | 'me'
  | 'overview'
  | 'members'
  | 'member'
  | 'diplomats'
  | 'requests'
  | 'events'
  | 'event'
  | 'occurrence'
  | 'attendance'
  | 'event-presets'
  | 'giftcodes'
  | 'giftcode'
  | 'donations'
  | 'donation-settings'
  | 'activity'
  | 'alliances'
  | 'settings'
  | 'discord-users'
  | 'portal-channels'
  | 'ai-settings'
  | 'ai-usage';
/** The codes of /admin/login?error=. */
export type SignInError =
  | 'denied'
  | 'expired'
  | 'not_staff'
  | 'not_in_server'
  | 'discord_unavailable'
  | 'signed_out'
  | 'portal_expired'
  | 'portal_closed'
  | 'unavailable';
export interface AlliancesList {
  alliances: Alliance[];
}
export interface LogoutBody {
  everywhere?: boolean;
}
// The queries and bodies of the members, the requests and Add member.
export type MemberStatusFilter = MemberStatus | 'any';
export type MemberSort = 'member' | 'rank' | 'furnace' | 'attendance' | 'joined';
export type SortDir = 'asc' | 'desc';
export interface MembersQuery {
  alliance?: Id;
  status?: MemberStatusFilter;
  q?: string;
  filter?: MemberPill;
  sort?: MemberSort;
  dir?: SortDir;
}
export interface RankBody {
  rank: Rank;
}
export interface TransferBody {
  allianceId: Id;
}
export interface DiplomatBody {
  on: boolean;
}
export interface DiscordUsersList {
  users: DiscordUser[];
}
export interface AddBody {
  /** The Discord snowflake; null: a player without Discord. */
  userId: Id | null;
  fid: string;
  rank: Rank;
  allianceId: Id | null;
}
export interface AddDetailsBody {
  nickname: string;
  furnace: string;
}
export interface RejectBody {
  reason: string;
}
// The queries, bodies and answers of the events and the attendance.
export type EventStatusFilter = 'active' | 'paused' | 'all';
export interface EventsQuery {
  alliance?: Id | 'state';
  status?: EventStatusFilter;
}
export interface EventsList {
  events: EventListItem[];
}
export interface EventPresetsList {
  presets: EventPresetView[];
}
export interface OccurrencesQuery {
  before?: ISO;
  limit?: number;
}
export interface OccurrencesPage {
  occurrences: Occurrence[];
  next: ISO | null;
}
export interface EventStatusResult extends ActionResult {
  event: AllianceEvent;
  next: Occurrence | null;
}
export type AttendancePeriod = '4w' | '8w';
export interface AttendanceQuery {
  alliance?: Id;
  event?: Id;
  period?: AttendancePeriod;
}
export interface MarkBody {
  present: boolean;
}
export interface MarkResult {
  row: PersonRow;
}
// The queries, bodies and answers of the activity, the gift codes, the donations, the alliances, the exports and
// the settings.
export interface ActivityQuery {
  group?: ActivityGroup;
  /** The identity (uuid) of the actor, or 'system' for the rows of the bot. */
  actor?: Id | 'system';
  q?: string;
  before?: string;
  limit?: number;
}
export interface AddCodeBody {
  code: string;
}
export interface PauseQueueBody {
  note?: string;
}
export interface QueueResult extends ActionResult {
  queue: GiftCodeQueue;
}
export interface DonationsQuery {
  month?: string;
  tests?: '0' | '1';
}
export interface DonationSettingsBody {
  description: string;
  monthlyCosts: string;
  links: { label: string; url: string }[];
  monthlyGoal: string;
  coffeePrice: string;
}
export interface AllianceBody {
  tag: string;
  name: string;
  kind: string;
  state: number;
}
export interface AllianceResult extends ActionResult {
  alliance: Alliance;
}
