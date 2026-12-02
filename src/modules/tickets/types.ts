import { z } from 'zod';
import type { IdentityId } from '../../core/identity/types.ts';
import type { Rank } from '../../core/permissions.ts';

export const TICKET_TYPES = ['application', 'support', 'diplomacy', 'report'] as const;
export type TicketType = (typeof TICKET_TYPES)[number];
export type TicketStatus = 'open' | 'closing' | 'closed';

export function isTicketType(v: string): v is TicketType {
  return (TICKET_TYPES as readonly string[]).includes(v);
}

const playerSchema = z.object({
  fid: z.string(),
  nickname: z.string(),
  furnaceLevel: z.number().int().nullable(),
  kid: z.number().int().nullable(),
  allianceTag: z.string().nullable(),
  allianceRank: z.string().nullable(),
});

/** form_data: what the author typed and, for applications, what Whiteout Stats said at opening. */
export const ticketFormSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('application'),
    fid: z.string(),
    furnaceLevel: z.number().int().nullable(),
    why: z.string(),
    /** The author's server name at opening: the nickname proposed at Accept when the lookup found nothing. */
    discordName: z.string(),
    lookup: z.enum(['found', 'not_found', 'unavailable']),
    player: playerSchema.nullable(),
    previouslyApproved: z.boolean(),
  }),
  z.object({ type: z.literal('support'), topic: z.string(), description: z.string() }),
  z.object({
    type: z.literal('diplomacy'),
    allianceState: z.string(),
    topic: z.string(),
    message: z.string(),
  }),
  z.object({
    type: z.literal('report'),
    reportedUserId: z.string(),
    /** A person of the portal without Discord: reportedUserId is then ''. */
    reportedIdentityId: z.string().optional(),
    what: z.string(),
    /** True when the reported user held the Moderator role at opening; missing on the other reports. */
    reportedModerator: z.boolean().optional(),
  }),
]);
export type TicketForm = z.infer<typeof ticketFormSchema>;
export type ApplicationForm = Extract<TicketForm, { type: 'application' }>;
export type SimpleForm = Exclude<TicketForm, { type: 'application' }>;
export type ReportForm = Extract<TicketForm, { type: 'report' }>;

export interface TicketRow {
  id: number;
  type: TicketType;
  authorId: IdentityId;
  allianceId: number | null;
  channelId: string;
  cardMessageId: string;
  status: TicketStatus;
  claimedBy: IdentityId | null;
  form: TicketForm;
  lastActivityAt: Date;
  createdAt: Date;
  /** Null for a ticket the bot closed itself (its channel was deleted by hand). */
  closedBy: IdentityId | null;
  closedAt: Date | null;
  closeReason: string | null;
  transcriptMessageId: string | null;
}

export interface NewTicket {
  type: TicketType;
  authorId: IdentityId;
  allianceId: number | null;
  form: TicketForm;
  now: Date;
  /** People who reach the ticket through ticket_participants (the author without Discord). */
  participants?: readonly IdentityId[];
  /** No ticket sooner than this after the author's last one, of any type (the portal); Discord leaves it out. */
  minIntervalMs?: number;
}

/** The fields of the open form as typed, before validation. */
export type OpenInput =
  | { type: 'application'; allianceId: number; fid: string; furnace: string; why: string }
  | { type: 'support'; topic: string; description: string }
  | { type: 'diplomacy'; allianceState: string; topic: string; message: string }
  | { type: 'report'; reportedUserId: string | null; reportedIdentityId?: IdentityId; what: string };

/** What the Accept & register form offers. */
export interface AcceptForm {
  ranks: Rank[];
  suggested: Rank;
  /** The nickname to confirm when Whiteout Stats did not find the player; null when it did. */
  nickname: string | null;
}
