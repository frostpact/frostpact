import { PermissionFlagsBits as P } from 'discord.js';
import { MODERATOR_ROLE_KEY } from '../../core/actor.ts';
import type { ResolvedOverwrite } from '../../core/gateway/types.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import { isStaffOf, type Actor } from '../../core/permissions.ts';
import { BOT_ALLOW, MANAGE, maskFor, SEND, VIEW } from '../structure/overwrites.ts';
import type { TicketForm, TicketType } from './types.ts';

/** Creating threads and writing in them: never in a ticket, so every message ends up in its transcript. */
export const TICKET_THREADS = P.CreatePublicThreads | P.CreatePrivateThreads | P.SendMessagesInThreads;
/** The author and the users added to a ticket. */
export const AUTHOR_ALLOW = (VIEW | SEND) & maskFor('text') & ~TICKET_THREADS;
/** The staff roles of a ticket. */
export const STAFF_ALLOW = (VIEW | SEND | MANAGE) & maskFor('text') & ~TICKET_THREADS;

export interface TicketScope {
  type: TicketType;
  allianceId: number | null;
  /** Read for reports (reportedModerator); left out, a report is not one on a Moderator. */
  form?: TicketForm;
}

export type StaffRoleRef =
  { key: 'r4' | 'r5'; allianceId: number } | { key: typeof MODERATOR_ROLE_KEY; allianceId: null };

/** Where the transcript goes: #ticket-logs for applications and alliance support, #bot-log (Admin only) otherwise. */
export function transcriptChannelKey(scope: TicketScope): 'ticket-logs' | 'bot-log' {
  if (scope.type === 'application') return 'ticket-logs';
  return scope.type === 'support' && scope.allianceId !== null ? 'ticket-logs' : 'bot-log';
}

/** A report on a user who held the Moderator role at opening: only the Admins handle it. */
export function isAdminOnlyTicket(scope: TicketScope): boolean {
  return scope.form?.type === 'report' && scope.form.reportedModerator === true;
}

/**
 * Reports and the support tickets of Guests (without an alliance): the Moderators handle them, with the Admins.
 * A report on a Moderator is not one of them.
 */
export function isModeratorTicket(scope: TicketScope): boolean {
  if (isAdminOnlyTicket(scope)) return false;
  return scope.type === 'report' || (scope.type === 'support' && scope.allianceId === null);
}

/** The roles that see and handle a ticket. Admins always do, through Administrator. */
export function staffRoles(scope: TicketScope, activeAllianceIds: readonly number[]): StaffRoleRef[] {
  if (isAdminOnlyTicket(scope)) return [];
  if (isModeratorTicket(scope)) return [{ key: MODERATOR_ROLE_KEY, allianceId: null }];
  if (scope.type === 'diplomacy') return activeAllianceIds.map((allianceId) => ({ key: 'r5', allianceId }));
  // Applications and alliance support. An R5 does not always have the R4 role: both are listed.
  return scope.allianceId === null
    ? []
    : [
        { key: 'r4', allianceId: scope.allianceId },
        { key: 'r5', allianceId: scope.allianceId },
      ];
}

/** The same rule as staffRoles, for Claim, Add user, Accept and Close. */
export function canHandleTicket(actor: Actor, scope: TicketScope): boolean {
  if (actor.isAdmin) return true;
  if (isAdminOnlyTicket(scope)) return false;
  if (isModeratorTicket(scope)) return actor.isModerator;
  if (scope.type === 'diplomacy') return actor.level === 5;
  return scope.allianceId !== null && isStaffOf(actor, scope.allianceId);
}

/** Close: the staff of the ticket and its author. */
export function canCloseTicket(actor: Actor, ticket: TicketScope & { authorId: IdentityId }): boolean {
  return actor.identityId === ticket.authorId || canHandleTicket(actor, ticket);
}

export interface TicketAccessIds {
  everyoneRoleId: string;
  botUserId: string;
  /** The author's snowflake; null for an author without Discord, who gets no overwrite. */
  authorDiscordId: string | null;
  staffRoleIds: readonly string[];
}

/**
 * Hidden from everyone; the bot as for every managed channel; the author and the staff roles inside. The server
 * permissions of @everyone, which the bot does not manage, can give the thread ones: the @everyone overwrite denies
 * them, and only the bot's overwrite gives them back.
 */
export function ticketOverwrites(ids: TicketAccessIds): ResolvedOverwrite[] {
  return [
    { id: ids.everyoneRoleId, type: 'role', allow: 0n, deny: P.ViewChannel | TICKET_THREADS },
    { id: ids.botUserId, type: 'member', allow: BOT_ALLOW & maskFor('text'), deny: 0n },
    // An author without Discord is not in the server: no member overwrite.
    ...(ids.authorDiscordId === null
      ? []
      : [{ id: ids.authorDiscordId, type: 'member', allow: AUTHOR_ALLOW, deny: 0n } as ResolvedOverwrite]),
    ...ids.staffRoleIds.map((id): ResolvedOverwrite => ({ id, type: 'role', allow: STAFF_ALLOW, deny: 0n })),
  ];
}
