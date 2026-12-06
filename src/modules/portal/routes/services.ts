import type { SseHub } from '../../../core/web/sse.ts';
import { ApiError } from '../../../core/web/errors.ts';
import type { BridgeServices } from '../../bridge/services.ts';
import type { CalendarService } from '../calendar/calendar.ts';
import type { DraftWriter } from '../chat/draftWriter.ts';
import type { ChatNames } from '../chat/names.ts';
import type { ForumReader } from '../chat/forumReader.ts';
import type { ChatReader } from '../chat/reader.ts';
import type { ChatStream } from '../chat/stream.ts';
import type { PostWriter } from '../chat/postWriter.ts';
import type { ChatWriter } from '../chat/writer.ts';
import { portalStrings } from '../strings.ts';
import type { PortalAuth } from '../auth/portalAuth.ts';
import type { PortalSessionDeps } from '../auth/session.ts';
import type { PortalDeps } from '../deps.ts';
import type { DiscordLinkService } from '../discordLink.ts';
import type { ChannelWatch } from '../push/watching.ts';
import type { PeoplePicks } from '../people.ts';
import type { PortalNotifications } from '../notify/notifications.ts';
import type { PortalRegistration } from '../registration.ts';
import type { PortalSuggestions } from '../suggestions.ts';
import type { PortalTickets } from '../tickets.ts';

/** The chat of the portal: the bridge and what reads and writes through it. */
export interface ChatServices {
  bridge: BridgeServices;
  names: ChatNames;
  reader: ChatReader;
  /** The forums an Admin linked. */
  forums: ForumReader;
  writer: ChatWriter;
  /** Posts of the linked forums. */
  posts: PostWriter;
  /** The writing help of the posts; null without the writing module. */
  drafts: DraftWriter | null;
  stream: ChatStream;
}

/** What the route groups share, built once by createPortalApp. */
export interface PortalServices {
  deps: PortalDeps;
  auth: PortalAuth;
  session: PortalSessionDeps;
  /** The open streams. */
  hub: SseHub;
  registration: PortalRegistration;
  discordLink: DiscordLinkService;
  /** The bell of the portal. */
  notifications: PortalNotifications;
  /** The personal calendar. */
  calendar: CalendarService;
  /** The channel each session has on screen. */
  watching: ChannelWatch;
  /** The opaque tokens of the people search. */
  picks: PeoplePicks;
  /** Null without the bridge module. */
  chat: ChatServices | null;
  /** The tickets; null without the tickets module or the bridge. */
  tickets: PortalTickets | null;
  /** The suggestions; null without the suggestions module. */
  suggestions: PortalSuggestions | null;
}

/** The chat, or 404 "turned off" when the bot runs without the bridge. */
export function requireChat(s: PortalServices): ChatServices {
  if (s.chat === null) throw new ApiError(404, 'not_found', portalStrings.moduleOff);
  return s.chat;
}

/** The tickets, or 404 "turned off" without the tickets module or the bridge. */
export function requireTickets(s: PortalServices): PortalTickets {
  if (s.tickets === null) throw new ApiError(404, 'not_found', portalStrings.moduleOff);
  return s.tickets;
}

/** The suggestions, or 404 "turned off" without the suggestions module. */
export function requireSuggestions(s: PortalServices): PortalSuggestions {
  if (s.suggestions === null) throw new ApiError(404, 'not_found', portalStrings.moduleOff);
  return s.suggestions;
}
