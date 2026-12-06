import type { ErrorKey } from '../../../core/errorKeys.ts';
import type { Id, ISO } from '../../../core/web/apiTypes.ts';

export type { ErrorKey };
export type PortalLanguage = 'en' | 'ru' | 'tr' | 'zh-CN' | 'de' | 'fr' | 'es' | 'pt-BR' | 'it';
export type Rank = 'R1' | 'R2' | 'R3' | 'R4' | 'R5';
export type PortalMemberStatus = 'pending' | 'approved' | 'rejected' | 'left';

export interface PortalMemberState {
  status: PortalMemberStatus;
  allianceTag: string;
  rank: Rank;
  requestedAt: ISO;
  /** The reason the staff wrote, for a rejected request. */
  rejectedReason: string | null;
  /** When a rejected person may ask again: 24 hours after the rejection. */
  retryAt: ISO | null;
}

export interface PortalMe {
  identityId: Id;
  /** The Discord name, or the nickname of the main account, or "Portal member". */
  name: string;
  hasDiscord: boolean;
  member: PortalMemberState | null;
  staff: { level: 0 | 1 | 4 | 5; isAdmin: boolean; isModerator: boolean; allianceId: Id | null };
  /** Null: the language of the browser. */
  language: PortalLanguage | null;
  /** PORTAL_OPEN: false shows "The portal isn't open yet." to everyone but the Admins. */
  open: boolean;
  modules: {
    giftcodes: boolean;
    events: boolean;
    chat: boolean;
    tickets: boolean;
    suggestions: boolean;
    /** The writing help of the forum posts (Help me write, Update with AI). */
    writing: boolean;
  };
  /** Channels that are not muted and have unread messages. */
  unread: number;
  /** The silence of the portal or the timeout of Discord, until when. */
  silencedUntil: ISO | null;
  /** The pushes the person wants. */
  push: PushPrefs;
  /** Unread notifications of the bell. */
  notifications: number;
  /** The open tickets of the person (author, added, taken) with unread messages. */
  tickets: number;
  /**
   * The staff panel, for the Admins, R4 and R5 with or without Discord: More shows Staff panel and the staff
   * push leads there through the hand-off route; null for everyone else.
   */
  panelUrl: string | null;
}

/** The body; `requests` for the staff push, `home` (the default) for the row of More. */
export interface StaffHandoffBody {
  to?: 'home' | 'requests';
}

/** The address of the panel with a code of 60 seconds, used once. */
export interface StaffHandoff {
  url: string;
  expiresAt: ISO;
}

export type PortalSignInError =
  | 'denied'
  | 'expired'
  | 'discord_unavailable'
  | 'not_in_server'
  | 'portal_closed'
  | 'link_expired'
  | 'signed_out';

/** What Whiteout Stats knows about the Player ID, or that the data must be typed. */
export type RegisterPreview =
  | {
      kind: 'found';
      player: {
        fid: string;
        nickname: string;
        furnaceLevel: number | null;
        state: number | null;
        allianceTag: string | null;
        allianceRank: string | null;
      };
    }
  | { kind: 'manual'; reason: 'not_found' | 'unavailable' };

/** What the person confirmed or typed. */
export type PortalChoice = { kind: 'found' } | { kind: 'manual'; nickname: string; furnace: string };

/** A Discord account that asks to be linked to the member of the portal. */
export interface PortalLinkRequest {
  id: Id;
  /** The display name: chosen by the person who asks, so shown together with the username. */
  discordName: string;
  /** The unique Discord username, shown as "Name (@username)". */
  discordUsername: string;
  expiresAt: ISO;
}

/** One Player ID of the person. */
export interface PortalAccount {
  fid: string;
  kind: 'main' | 'farm';
  nickname: string;
  furnaceLevel: number | null;
  state: number | null;
  inGame: { allianceTag: string | null; rank: string | null } | null;
  giftcodes: boolean;
}

export interface PortalProfile {
  accounts: PortalAccount[];
  maxFarmAccounts: number;
  /** Null when the events module is off or the person is not an approved member. */
  attendance: {
    rate30: number | null;
    rate8w: number | null;
    dots: { name: string; startsAt: ISO; state: string }[];
  } | null;
}

export type AddFarmResult =
  | { kind: 'added'; nickname: string; state: number | null }
  | { kind: 'manual'; fid: string; reason: 'not_found' | 'unavailable' };

export interface PortalGiftCodes {
  enabled: boolean;
  paused: boolean;
  codes: {
    code: string;
    firstSeenAt: ISO;
    /** The accounts of the person with a result for this code, the main one first; one without a result is not listed. */
    accounts: {
      fid: string;
      nickname: string;
      status: 'pending' | 'success' | 'already_claimed' | 'failed' | 'skipped';
    }[];
  }[];
}

/** A browser the person is signed in on. */
export interface PortalDevice {
  device: string;
  createdAt: ISO;
  lastSeenAt: ISO;
  current: boolean;
}

/** What a person may do in a channel of the chat, from the permissions of Discord. */
export interface ChannelAbilities {
  /** ViewChannel and ReadMessageHistory. */
  view: boolean;
  /** SendMessages (SendMessagesInThreads in a thread). */
  write: boolean;
  attach: boolean;
  mentionEveryone: boolean;
  /** Deletes the messages of the others. */
  manageMessages: boolean;
}

export interface PortalChannel {
  id: Id;
  name: string;
  category: { id: Id; name: string } | null;
  kind: 'linked' | 'ticket' | 'suggestion' | 'forum';
  /** A forum of the Chat: 'forum' or 'media' (its icon and its page); null for any other place. */
  forumType: 'forum' | 'media' | null;
  can: ChannelAbilities;
  unread: number;
  /** Unread messages that mention or answer the person. */
  mentions: number;
  muted: boolean;
  lastMessageId: Id | null;
}

export interface PortalAuthor {
  /** The identity of the author, when the bot knows it. */
  id: Id | null;
  /** Null: someone who left the server ("Former member" in the portal). */
  name: string | null;
  kind: 'discord' | 'portal' | 'bot' | 'webhook';
  /** A message of the portal written by a person who has Discord. */
  discord: boolean;
}

export interface PortalAttachment {
  id: Id;
  name: string;
  size: number;
  /** jpg, png, gif or webp: shown inline; anything else is a download. */
  image: boolean;
  width: number | null;
  height: number | null;
  /** `/media/a/{message}/{attachment}`; null over 25 MB (name and size only). */
  url: string | null;
  /** The alt text written on Discord; null without one (the portal then shows the name of the file). */
  alt: string | null;
}

export interface PortalEmbed {
  title: string | null;
  description: string | null;
  url: string | null;
  color: number | null;
  fields: { name: string; value: string; inline: boolean }[];
  footer: string | null;
  /** The URL of the image of the card (one of the attachments of the message), or null. */
  image: string | null;
}

export interface PortalReaction {
  emoji: { id: Id | null; name: string; url: string | null };
  count: number;
}

/** A message of the chat. `content` is the markdown of Discord, mentions included. */
export interface PortalMessage {
  id: Id;
  channelId: Id;
  author: PortalAuthor;
  content: string;
  replyTo: { id: Id; author: string | null; excerpt: string } | null;
  embeds: PortalEmbed[];
  attachments: PortalAttachment[];
  reactions: PortalReaction[];
  /** The identities the message mentions or answers. */
  mentioned: Id[];
  viaPortal: boolean;
  /** Forwarded on Discord: content, embeds and attachments are those of the original message. */
  forwarded: boolean;
  status: 'sent' | 'sending' | 'failed';
  createdAt: ISO;
  editedAt: ISO | null;
  /** The occurrence this message announces (a card of the bot): the portal shows its answers. */
  eventOccurrenceId: Id | null;
}

/** The names of the mentions of some messages: `<@id>`, `<@&id>`, `<#id>`. */
export interface PortalNames {
  users: Record<Id, string>;
  roles: Record<Id, string>;
  channels: Record<Id, string>;
}

/** The newest messages before `before`, oldest first. */
export interface PortalMessagePage {
  messages: PortalMessage[];
  names: PortalNames;
  hasMore: boolean;
}

/** The text, with the tokens of the mentions, the message it answers and the images. */
export interface SendMessageBody {
  content: string;
  replyToId?: Id;
  uploadIds?: Id[];
}

export interface PortalUpload {
  id: Id;
  mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';
  size: number;
}

export type PortalTranslation =
  | { kind: 'translated'; text: string; sourceLanguage: string }
  | {
      kind: 'already' | 'nothing' | 'limited' | 'budget' | 'unavailable' | 'refused' | 'too_long' | 'failed';
    };

/** A person who sees the channel; `token` is the text the composer sends for them. */
export interface PortalMentionCandidate {
  token: string;
  name: string;
  portal: boolean;
}

export type SilenceMinutes = 10 | 60 | 1440 | 10080;
export interface SilenceBody {
  minutes: SilenceMinutes | null;
  reason: string;
}

/** The data of the events of the stream. */
export interface ChatMessageEvent {
  message: PortalMessage;
  names: PortalNames;
}
export interface ChatDeleteEvent {
  channelId: Id;
  id: Id;
}
export interface ChatReactionEvent {
  channelId: Id;
  id: Id;
  reactions: PortalReaction[];
}

/** The pushes of the portal; `request` cannot be turned off, `ticket` comes with the tickets module. */
export type PushType = 'mention' | 'event' | 'ticket' | 'request' | 'staff' | 'follow';

/** The choices of the pushes; everything on but `staff`. */
export interface PushPrefs {
  mention: boolean;
  event: boolean;
  ticket: boolean;
  staff: boolean;
}

/** What a push carries to the service worker: nothing else. */
export interface PortalPush {
  type: PushType;
  title: string;
  body: string;
  /** Always a page of the portal (`/portal/…`): the staff push opens `/portal/staff/requests`. */
  url: string;
}

/** A subscription of the browser; `language` is the one the portal shows (used when the profile has none). */
export interface PushSubscriptionBody {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  language: PortalLanguage;
}

/** The repetition of an event; the week days are those of UTC (0 = Sunday): the portal shows them in its own zone. */
export type PortalRecurrence =
  { kind: 'once' } | { kind: 'every_n_days'; intervalDays: number } | { kind: 'weekly'; weekdays: number[] };

/** An open occurrence the person sees on Discord. */
export interface PortalEvent {
  occurrenceId: Id;
  eventId: Id;
  name: string;
  emoji: string;
  /** The tag of the alliance; null for a state event. */
  allianceTag: string | null;
  startsAt: ISO;
  durationMinutes: number;
  recurrence: PortalRecurrence;
  /** posted: the announcement is out and the answers are open (after the end too, until the closing). */
  status: 'scheduled' | 'posted';
  /** For a scheduled one: when the announcement goes out and the answers open; null when posted. */
  answersFrom: ISO | null;
  /** The answers of the announcement; empty: an event without answers. */
  options: string[];
  /** How many chose each option, in the order of `options`. */
  counts: number[];
  /** The option the person chose, or null. */
  mine: string | null;
}

export interface PortalEvents {
  events: PortalEvent[];
}

/** The index of the option in `options`. */
export interface RsvpBody {
  option: number;
}

/** The occurrence after the answer; null when it closed meanwhile. */
export interface RsvpResult {
  event: PortalEvent | null;
}

/** Whether the person has a calendar address; the address itself is shown only once. */
export interface PortalCalendar {
  active: boolean;
  createdAt: ISO | null;
}

/** The new address, `https://…/cal/{token}.ics`. */
export interface CalendarLink {
  url: string;
}

/**
 * The `params` of each type: approved { alliance, rank }, rejected { alliance, reason },
 * discord_linked { name, username }, silenced { time, reason }, unsilenced {}; ticket_closed { ticket, by, reason, id },
 * ticket_added { ticket, by, id }, suggestion_status { id, title, status, reason }.
 */
export type PortalNotificationType =
  | 'approved'
  | 'rejected'
  | 'discord_linked'
  | 'silenced'
  | 'unsilenced'
  | 'ticket_closed'
  | 'ticket_added'
  | 'suggestion_status';

export interface PortalNotification {
  id: Id;
  type: PortalNotificationType;
  params: Record<string, string>;
  createdAt: ISO;
  read: boolean;
}

export interface PortalNotificationList {
  /** The last 30 days, newest first, at most 50. */
  notifications: PortalNotification[];
  unread: number;
}

/** PUT /api/portal/watching: the channel on screen, null when none is. */
export interface WatchingBody {
  channelId: Id | null;
}

/** The four types of Discord; the portal opens only `support` and `report`. */
export type PortalTicketType = 'application' | 'support' | 'diplomacy' | 'report';
export type PortalTicketStatus = 'open' | 'closing' | 'closed';
/** How the person reaches a ticket: its author, added to it, or its staff. */
export type PortalTicketRole = 'author' | 'added' | 'staff';

export interface PortalTicketSummary {
  id: Id;
  /** "#0042": the only name of a ticket in a push or a notification. */
  number: string;
  type: PortalTicketType;
  status: PortalTicketStatus;
  allianceTag: string | null;
  role: PortalTicketRole;
  claimed: boolean;
  createdAt: ISO;
  closedAt: ISO | null;
  /** Unread messages of the person; 0 for a closed ticket or one whose channel is not in the portal. */
  unread: number;
}

export interface PortalTicketList {
  tickets: PortalTicketSummary[];
  /** What the person may open now from the portal: nothing when silenced, no type already open. */
  canOpen: ('support' | 'report')[];
}

/** The fields as the author typed them; `reported` is the name of the reported person, never an id. */
export type PortalTicketForm =
  | { type: 'support'; topic: string; description: string }
  | { type: 'report'; reported: string; what: string }
  | { type: 'diplomacy'; allianceState: string; topic: string; message: string }
  | { type: 'application'; fid: string; why: string };

export interface PortalTicket extends PortalTicketSummary {
  author: string;
  claimedBy: string | null;
  form: PortalTicketForm;
  /** The reason of a closed ticket, as plain text as the bell shows it: only its author sees a closed ticket. */
  closeReason: string | null;
  /** The conversation (the chat routes on this channel); null when closed or when its channel is not in the portal. */
  channel: PortalChannel | null;
  can: { close: boolean; claim: boolean; addUser: boolean };
}

/** The body of the tickets route POST; `person` is a token of the people search. */
export type OpenTicketBody =
  { type: 'support'; topic: string; description: string } | { type: 'report'; person: string; what: string };

export interface OpenTicketResult {
  id: Id;
}

export interface CloseTicketBody {
  reason: string;
}

export interface AddTicketUserBody {
  person: string;
}

/** GET /api/portal/people: the same shape for everyone, an opaque token. */
export interface PortalPersonPick {
  token: string;
  name: string;
  alliance: string | null;
}

export interface PortalPeople {
  people: PortalPersonPick[];
}

export type PortalSuggestionStatus = 'open' | 'under_review' | 'accepted' | 'rejected' | 'done';
export type PortalVote = 1 | -1;

export interface PortalSuggestionSummary {
  id: Id;
  title: string;
  status: PortalSuggestionStatus;
  allianceTag: string | null;
  up: number;
  down: number;
  myVote: PortalVote | null;
  createdAt: ISO;
}

export interface PortalSuggestionList {
  suggestions: PortalSuggestionSummary[];
  hasMore: boolean;
  /** The alliances of the filter (the active ones). */
  alliances: { id: Id; tag: string }[];
  /** False when the person is silenced (the 10 minutes are told by the error of the POST). */
  canPost: boolean;
}

export interface PortalSuggestion extends PortalSuggestionSummary {
  body: string;
  /** The name of the signature; null for an anonymous suggestion: never who wrote it. */
  author: string | null;
  anonymous: boolean;
  statusReason: string | null;
  /** True only for its author: the page tells them that their replies show their name. */
  own: boolean;
  canVote: boolean;
  canChangeStatus: boolean;
  /** The replies (the chat routes on the thread); null without the chat or when the post is gone. */
  thread: PortalChannel | null;
}

export interface SuggestionBody {
  title: string;
  description: string;
  anonymous: boolean;
}

export interface SuggestionCreated {
  id: Id;
}

/** Null takes the vote away. */
export interface VoteBody {
  value: PortalVote | null;
}

export interface VoteResult {
  up: number;
  down: number;
  myVote: PortalVote | null;
}

export interface SuggestionStatusBody {
  status: PortalSuggestionStatus;
  /** Optional: an empty text is no reason. */
  reason: string;
}

/** What #donations and #supporters already show, nothing more. */
export interface PortalDonations {
  /** Markdown of Discord, as the panel #donations has it. */
  description: string;
  monthlyCosts: string;
  /** The links of the panel, Ko-fi first. */
  links: { label: string; url: string; kofi: boolean }[];
  /** The goal of the current month (UTC), counted as the announcements count it; null without a goal. */
  goal: { month: string; amount: number; currency: string; total: number; percent: number } | null;
  /** The last 10 announced in #supporters, newest first. */
  supporters: PortalSupporter[];
}

export interface PortalSupporter {
  /** Null: a donor who did not make the name public ("An anonymous chief"). */
  name: string | null;
  message: string | null;
  kind: 'donation' | 'subscription';
  coffees: number | null;
  at: ISO;
}

export type PortalForumSort = 'activity' | 'created';
export type PortalForumView = 'list' | 'gallery';

export interface PortalForumTag {
  id: Id;
  name: string;
  /** A Unicode emoji, or null. */
  emoji: string | null;
  /** Only who manages the posts applies it. */
  moderated: boolean;
}

/** GET /api/portal/forums/:id: a forum an Admin linked that the person sees. */
export interface PortalForum {
  id: Id;
  name: string;
  /** A media channel always shows its posts as a gallery. */
  type: 'forum' | 'media';
  /** The guidelines of the forum, markdown of Discord; null without. */
  guidelines: string | null;
  tags: PortalForumTag[];
  /** A new post needs a tag. */
  requireTag: boolean;
  /** Seconds between two posts of a person and between two messages of a post; 0: none. */
  slowmode: { post: number; reply: number };
  /** The order and the view of the forum on Discord, when the person has not chosen one. */
  defaultSort: PortalForumSort;
  defaultView: PortalForumView;
  muted: boolean;
  /** The person follows its new posts. */
  followed: boolean;
  /**
   * `read` always (else 404); `write`: answering in its posts (Send Messages in Threads); `createPost`: a new post (Send
   * Messages); `attach`: images on a new post; `moderate`: pin, lock, close, edit and delete any post (Manage Threads).
   * A timeout of Discord takes all but `read` away.
   */
  can: { read: boolean; write: boolean; createPost: boolean; attach: boolean; moderate: boolean };
}

/** A post in the list of its forum. */
export interface PortalForumPost {
  id: Id;
  title: string;
  /** Who made it; `name` null: someone who left ("Former member"). */
  author: { id: Id | null; name: string | null };
  createdAt: ISO;
  /** Its newest message, else its creation. */
  lastActivityAt: ISO;
  pinned: boolean;
  /** Closed on Discord (archived). */
  archived: boolean;
  locked: boolean;
  /** The names of its tags, in the order of the forum. */
  tags: string[];
  unread: number;
  mentions: number;
  /** The person follows it (a push for every message). */
  followed: boolean;
  /** The person muted it: no push, out of the counts of the Chat. */
  muted: boolean;
  /** About 150 characters of its first message as plain text; '' without one. */
  excerpt: string;
  /** The first image of its first message (`/media/a/…`), or null. */
  image: string | null;
}

/** GET /api/portal/forums/:id/posts: the pinned post on the first page only, when it passes the filters. */
export interface PortalForumPostPage {
  pinned: PortalForumPost | null;
  posts: PortalForumPost[];
  /** The `cursor` of the next page; null: this is the last. */
  nextCursor: string | null;
}

/** GET /api/portal/forums/:id/posts/:postId. */
export interface PortalForumPostDetail {
  post: PortalForumPost;
  /** The conversation (the chat routes on the post), named after its title. */
  place: PortalChannel;
  /** The older messages of the post could not be loaded: the page shows the first one and a Retry. */
  historyFailed: boolean;
  /** `edit`: title, tags, close and open (its author, or a moderator); `moderate`: pin, lock, delete. */
  can: { edit: boolean; moderate: boolean };
}

/** POST /api/portal/forums/:id/posts: a new post; its text is split into messages of Discord. */
export interface CreatePostBody {
  title: string;
  /** Ids of the tags of the forum; a moderated one only for who moderates. */
  tags: Id[];
  content: string;
  /** Images on the first message (POST /api/portal/uploads with the id of the forum). */
  uploadIds?: Id[];
  /** The draft of the writing help the post comes from. */
  draftId?: Id;
}

/** The answer of POST /api/portal/forums/:id/posts (201). */
export interface CreatedPost {
  postId: Id;
  /** False: the moderated tags could not be applied (the post has the others). */
  tagsApplied: boolean;
  /** The post is on Discord but the portal could not finish it: a message may be missing; never post it again. */
  incomplete?: boolean;
}

/**
 * PATCH /api/portal/forums/:id/posts/:postId: at least one change. Title, tags and `archived` (closed): the author or a
 * moderator; `pinned` and `locked`: a moderator. 204, then the post and its forum are read again.
 */
export interface ChangePostBody {
  title?: string;
  tags?: Id[];
  archived?: boolean;
  pinned?: boolean;
  locked?: boolean;
}

/** PUT /api/portal/channels/:id/follow: a post (every message) or a forum (every new post). */
export interface FollowBody {
  followed: boolean;
}

/** The data of the event `forum` of the stream. */
export interface ForumEventData {
  forumId: Id;
}

/** A request to the writing help: a new post of a forum, or an update of a post. */
export type WritingDraftBody =
  | { kind: 'create'; forumId: Id; notes: string; language: PortalLanguage; title?: string; uploadIds?: Id[] }
  | { kind: 'update'; forumId: Id; postId: Id; notes: string; language: PortalLanguage; uploadIds?: Id[] };

/** A draft of the writing help, for the person who asked for it, for 24 hours. */
export interface PortalWritingDraft {
  id: Id;
  kind: 'create' | 'update';
  forumId: Id;
  postId: Id | null;
  language: PortalLanguage;
  title: string | null;
  tagIds: Id[];
  messages: string[];
  changes: string[];
  questions: string[];
  /** An update: the post as the model got it, a message per entry. */
  current: string[] | null;
  /** An update Save can write: every message of the post is the person's, from the portal, unchanged since. */
  saveable: boolean;
  /** An update Save can write: whether each message of `current` has files now (Save leaves them in place). */
  currentFiles: boolean[] | null;
  expiresAt: string;
}

/** Save of an update: `incomplete` when it stopped halfway (the messages written stay). */
export interface SavedWritingUpdate {
  incomplete?: boolean;
}
