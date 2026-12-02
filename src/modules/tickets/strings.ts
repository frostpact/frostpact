import type { TicketType } from './types.ts';

export const ticketsStrings = {
  // Panel and types
  panelTitle: 'Need help? Open a ticket',
  panelBody: [
    'Pick the kind of ticket. Only you and the staff who handle it can see it.',
    '**Apply to join**: join one of our alliances.',
    '**Member support**: a problem with your registration or with the server.',
    '**Diplomacy**: talk to the R5s for another alliance or state.',
    '**Report to staff**: report a user to the staff, privately.',
  ].join('\n'),
  typeLabel: {
    application: 'Application',
    support: 'Member support',
    diplomacy: 'Diplomacy',
    report: 'Report',
  } satisfies Record<TicketType, string>,

  // Opening
  needsVisitor:
    'Tickets are for members, Guests and Diplomats. Press Visitor / Diplomat in #welcome first, then try again.',
  alreadyOpen: (channelId: string) => `You already have an open ticket of this kind: <#${channelId}>.`,
  alreadyOpenNoLink: 'You already have an open ticket of this kind.',
  tooSoon: (unixTs: number) => `You can open one ticket every 10 minutes. Try again <t:${unixTs}:R>.`,
  alreadyMemberApply: (tag: string) =>
    `You are already a member of ${tag}. To change alliance, open a Member support ticket.`,
  ticketsFull:
    'Too many tickets are open right now (the TICKETS category is full). Please try again later or contact an Admin.',
  fieldLength: (label: string, max: number) => `"${label}" must be 1–${max} characters.`,
  pickReportedUser: 'Pick the user you want to report.',
  opened: (channelId: string) => `✅ Ticket created: <#${channelId}>.`,
  openNotice: (mentions: readonly string[], label: string, who: string) =>
    `${mentions.join(' ')} 🎫 New **${label}** ticket from ${who}. The staff will answer here.`.trim(),

  // Card
  cardTitle: (number: string, label: string, tag: string | null) =>
    `Ticket ${number} · ${label}${tag ? ` · ${tag}` : ''}`,
  cardNoFlags: '✅ No warnings.',
  adminOnlyReport: '🔒 Only Admins handle this report: the reported user is a Moderator.',
  flagLookupUnavailable: '⚠️ Whiteout Stats was not available at opening: check the Player ID in game.',
  nobody: '—',
  someone: 'Someone',
  personGone: 'This person no longer exists.',

  // Claim and Add user
  claimNotice: (who: string) => `🙋 ${who} is handling this ticket.`,
  claimed: '✅ You are handling this ticket now.',
  alreadyClaimed: 'You are already handling this ticket.',
  userAdded: (who: string, by: string) => `➕ ${who} was added to this ticket by ${by}.`,
  added: (who: string) => `✅ ${who} can now see this ticket.`,
  alreadyInTicket: 'The author can already see the ticket.',
  alreadyAdded: 'This person is already in this ticket.',
  notAMember: 'Only approved members can be added to a ticket.',
  cannotAddBot: 'Bots cannot be added to a ticket.',

  // Close
  invalidReason: 'The reason must be 1–500 characters.',
  closeInProgress: 'This ticket is already being closed.',
  transcriptFailed: "Couldn't save the transcript, so the ticket stays open. Please try again in a moment.",
  closeFailed: "Couldn't close the ticket, so it stays open. Please try again in a moment.",
  channelKept:
    "✅ Ticket closed and transcript saved, but the channel couldn't be deleted: please delete it by hand.",
  dmClosed: (name: string, by: string, reason: string) =>
    `🔒 Your ticket **${name}** was closed by ${by}.\nReason: ${reason}`,
  logTitle: (name: string) => `🎫 ${name} · closed`,
  transcriptTruncated: (max: number) => `… truncated: only the first ${max} messages are included.`,
  orphanReason: 'channel deleted by hand',

  // Inactivity
  inactivityReminder: (mentions: readonly string[]) =>
    `⏰ ${mentions.join(' ')} This ticket has had no messages for 72 hours. Close it if it is solved.`,

  // Lookups
  notATicket: 'Use this command inside a ticket channel.',
  ticketClosed: 'This ticket is closed.',
  ticketNotFound: 'This ticket no longer exists.',

  // Accept & register
  notApplication: 'Accept & register works only on application tickets.',
  acceptAlreadyMember: (who: string, tag: string) =>
    `${who} is already an approved member of ${tag}. To move them, use Manage member → Move to another alliance.`,
  acceptPending: (who: string) =>
    `${who} already has a registration waiting in the staff channel: review it there.`,
  fidTakenStaff: (who: string) => `This Player ID is already registered by ${who}.`,
  allianceInactive: 'This alliance is archived, so the application can no longer be accepted.',
  acceptedNotice: (rank: string, by: string) => `✅ Approved as ${rank} by ${by}.`,
  accepted: (who: string, tag: string, rank: string) => `✅ ${who} approved in ${tag} as ${rank}.`,

  // Startup
  reopenFailed:
    '⚠️ Tickets: could not reopen the tickets whose Close was cut short by the last stop. Until the next restart they answer "This ticket is already being closed."',
  recoverFailed:
    '⚠️ Tickets: could not check the open tickets at startup. Some may get no 72-hour inactivity reminder until the next restart.',
  messageContentOff:
    '⚠️ The Message Content intent is off for this bot, so ticket transcripts will not contain what users wrote. Turn it on in the Discord Developer Portal (Bot → Privileged Gateway Intents).',
} as const;
