import { eventsStrings } from '../events/strings.ts';
import { giftcodesStrings } from '../giftcodes/strings.ts';
import { membersStrings } from '../members/strings.ts';

/** English texts of the staff API. */
export const adminStrings = {
  otherAlliance: 'This belongs to another alliance.',
  adminOnly: 'Only Admins can see this.',
  allianceNotFound: 'Alliance not found.',
  moduleOff: 'This part of the bot is turned off.',
  notFound: 'Not found.',
  diplomatR5: 'Only R5 and Admins can give the Diplomat role.',
  stateEventsAdmin: 'Only Admins manage state events.',
  queueAdmin: 'Only Admins can pause or resume the queue.',
  addCodesStaff: giftcodesStrings.staffOnly,
  // Members, requests and Add member.
  memberNotFound: 'Member not found.',
  ownMembership: 'You cannot change your own membership.',
  memberOtherAlliance: 'This member is in another alliance.',
  staffAbove: (rank: string) => `Only staff above ${rank} can do this.`,
  ranksBelowOwn: 'You can only give ranks below your own.',
  requestOtherAlliance: 'This request is for another alliance.',
  ownRequest: 'You cannot review your own request.',
  notApproved: (nickname: string) => `${nickname} is not an approved member.`,
  noOtherAlliance: 'There is no other active alliance.',
  // The Diplomat switch of a member without Discord.
  noDiscord: 'This member has no Discord account.',
  noPortalLink: 'Only approved or pending members can get a portal link.',
  discordLinked: 'Discord account linked.',
  silenced: (until: Date) => `Silenced in the portal until <t:${Math.floor(until.getTime() / 1000)}:f>.`,
  silenceLifted: 'The silence is lifted.',
  signedOutPortal: (n: number) => `Signed out of the portal on ${n} ${n === 1 ? 'device' : 'devices'}.`,
  portalLinkFailed:
    "The member was added, but the personal link couldn't be made: create one from the member's page.",
  typeTwo: 'Type at least 2 characters.',
  // The limit on the user search, and the zod messages of the newer fields.
  tooManySearches: 'Too many searches in a short time. Wait a minute and try again.',
  notAUser: 'Not a Discord user.',
  notAValidId: 'Not a valid id.',
  // Events and attendance.
  eventNotFound: 'Event not found.',
  occurrenceNotFound: 'Occurrence not found.',
  eventOtherAlliance: 'This event belongs to another alliance.',
  // The zod message of a time, the text of an event not in the catalog.
  notATime: 'Not a valid time.',
  unknownPreset: 'This event is not in the catalog.',
  // The first read of the server members after a restart, refused by Discord for a while (503 starting).
  membersBusy: 'The panel is still reading the server members from Discord. Try again in a minute.',
  // Activity, gift codes, donations, alliances, exports, settings.
  notACursor: 'Not a valid page of the log.',
  giftCodeNotFound: 'Gift code not found.',
  noteLength: 'The note must be 1–200 characters.',
  // The zod messages of a code in a path and of a month.
  notAGiftCode: 'Not a gift code.',
  notAMonth: 'Use a month as YYYY-MM.',
  // Settings → AI and AI usage.
  aiFeatureOff: 'This AI feature is turned off.',
  aiModel: 'Choose a model of the list.',
  aiEffort: 'Choose an effort of the list.',
  aiBudget: 'Use an amount from 0.01 to 1000, in whole cents.',
  aiLimit: 'Use a whole number from 1 to 1000.',
  notADay: 'Use a day as YYYY-MM-DD.',
  aiRangeOrder: 'The first day must not be after the last.',
  aiRangeLong: 'Choose at most 366 days.',
  presetScope: (scope: 'alliance' | 'state') =>
    scope === 'state'
      ? 'This event of the catalog is for the whole state: choose Whole state.'
      : 'This event of the catalog is for one alliance: choose an alliance.',
  // The rows of "Who can do what" (Settings).
  permissions: {
    review: 'Approve or reject requests',
    reviewNote: 'Of their own alliance, never their own request.',
    rank: 'Change a member rank',
    rankNote: 'Only ranks below their own.',
    move: 'Move or remove a member',
    moveNote: 'Only members ranked below them.',
    diplomat: 'Give the Diplomat role',
    events: 'Manage events of the alliance',
    stateEvents: 'Manage state events',
    attendance: 'Mark attendance',
    attendanceNote: 'Of the events they manage.',
    addCodes: 'Add a gift code',
    pauseQueue: 'Pause or resume the gift code queue',
    activity: 'See Activity',
    activityAll: 'All',
    activityOwn: 'Own alliance',
    donations: 'See Donations',
    alliances: 'Add or archive alliances',
  },
} as const;

/** The messages of the bot that point to Discord, written for the panel. */
const ADD_PENDING_ON_DISCORD = /: approve it from its card in #[a-z0-9]+-staff\.$/;

export const webRewrites = {
  eventNotFound: 'Event not found.',
  paused: 'The gift code queue is paused.',
  addExpired: 'This preview has expired: start again.',
  addPickAlliance: 'You are not in an alliance: choose one.',
  // Neutral: the request can be of another alliance, which the reader of the message does not see in Requests.
  addAlreadyPending: ': the staff of its alliance can review it in Requests.',
} as const;

/**
 * A message of a service as the panel shows it: the texts that send the staff to a slash command or a card in
 * Discord say what to do in the panel instead. Every other text stays as it is.
 */
export function webRewrite(text: string): string {
  if (text === eventsStrings.eventNotFound) return webRewrites.eventNotFound;
  if (text === giftcodesStrings.paused) return webRewrites.paused;
  if (text === membersStrings.addExpired) return webRewrites.addExpired;
  if (text === membersStrings.addPickAlliance) return webRewrites.addPickAlliance;
  return text.replace(ADD_PENDING_ON_DISCORD, webRewrites.addAlreadyPending);
}
