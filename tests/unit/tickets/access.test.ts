import { PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import type { ResolvedOverwrite } from '../../../src/core/gateway/types.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { testIdentity } from '../../helpers/people.ts';
import { BOT_ALLOW, maskFor } from '../../../src/modules/structure/overwrites.ts';
import {
  AUTHOR_ALLOW,
  canCloseTicket,
  canHandleTicket,
  isModeratorTicket,
  STAFF_ALLOW,
  staffRoles,
  TICKET_THREADS,
  ticketOverwrites,
  transcriptChannelKey,
  type TicketScope,
} from '../../../src/modules/tickets/access.ts';

const actor = (level: Actor['level'], allianceId: number | null, isAdmin = false): Actor => ({
  identityId: testIdentity(`u-${level}-${allianceId ?? 'none'}`),
  discordUserId: `u-${level}-${allianceId ?? 'none'}`,
  isAdmin,
  isModerator: false,
  allianceId,
  level,
});
const admin = actor(0, null, true);
const elmR4 = actor(4, 1);
const elmR5 = actor(5, 1);
const abcR5 = actor(5, 2);
const member = actor(1, 1);
const moderator: Actor = {
  ...actor(0, null),
  identityId: testIdentity('mod'),
  discordUserId: 'mod',
  isModerator: true,
};
const moderators = [{ key: 'moderator', allianceId: null }];

describe('ticket access', () => {
  it('gives each type the staff roles of the table', () => {
    expect(staffRoles({ type: 'application', allianceId: 1 }, [1, 2])).toEqual([
      { key: 'r4', allianceId: 1 },
      { key: 'r5', allianceId: 1 },
    ]);
    expect(staffRoles({ type: 'support', allianceId: 2 }, [1, 2])).toEqual([
      { key: 'r4', allianceId: 2 },
      { key: 'r5', allianceId: 2 },
    ]);
    expect(staffRoles({ type: 'support', allianceId: null }, [1, 2])).toEqual(moderators);
    expect(staffRoles({ type: 'diplomacy', allianceId: null }, [1, 2])).toEqual([
      { key: 'r5', allianceId: 1 },
      { key: 'r5', allianceId: 2 },
    ]);
    expect(staffRoles({ type: 'report', allianceId: null }, [1, 2])).toEqual(moderators);
  });

  it('gives the Moderators the reports and the support of Guests, and nothing else', () => {
    const scopes = [
      { type: 'application', allianceId: 1 },
      { type: 'support', allianceId: 1 },
      { type: 'support', allianceId: null },
      { type: 'diplomacy', allianceId: null },
      { type: 'report', allianceId: null },
    ] as const;
    expect(scopes.map(isModeratorTicket)).toEqual([false, false, true, false, true]);
    expect(scopes.map((scope) => canHandleTicket(moderator, scope))).toEqual([
      false,
      false,
      true,
      false,
      true,
    ]);
    expect(scopes.map((scope) => canHandleTicket({ ...elmR5, isModerator: true }, scope))).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(canCloseTicket(moderator, { type: 'report', allianceId: null, authorId: member.identityId })).toBe(
      true,
    );
    expect(canCloseTicket(moderator, { type: 'support', allianceId: 1, authorId: member.identityId })).toBe(
      false,
    );
  });

  it('leaves a report on a Moderator to the Admins only, and the other reports to the Moderators', () => {
    const onModerator: TicketScope = {
      type: 'report',
      allianceId: null,
      form: { type: 'report', reportedUserId: 'mod2', what: 'Rude', reportedModerator: true },
    };
    const onMember: TicketScope = {
      type: 'report',
      allianceId: null,
      form: { type: 'report', reportedUserId: 'u9', what: 'Rude' },
    };
    const moderatorR5 = { ...elmR5, isModerator: true };
    expect(isModeratorTicket(onModerator)).toBe(false);
    expect(staffRoles(onModerator, [1, 2])).toEqual([]);
    expect([admin, moderator, moderatorR5, elmR5].map((a) => canHandleTicket(a, onModerator))).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(canCloseTicket(moderator, { ...onModerator, authorId: member.identityId })).toBe(false);
    expect(canCloseTicket(member, { ...onModerator, authorId: member.identityId })).toBe(true);
    expect(isModeratorTicket(onMember)).toBe(true);
    expect(staffRoles(onMember, [1, 2])).toEqual(moderators);
    expect(canHandleTicket(moderator, onMember)).toBe(true);
  });

  it('lets the same people act on the ticket', () => {
    const application = { type: 'application', allianceId: 1 } as const;
    expect([admin, elmR4, elmR5, abcR5, member].map((a) => canHandleTicket(a, application))).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
    const guestSupport = { type: 'support', allianceId: null } as const;
    expect([admin, elmR4, elmR5].map((a) => canHandleTicket(a, guestSupport))).toEqual([true, false, false]);
    const diplomacy = { type: 'diplomacy', allianceId: null } as const;
    expect([admin, elmR4, elmR5, abcR5].map((a) => canHandleTicket(a, diplomacy))).toEqual([
      true,
      false,
      true,
      true,
    ]);
    const report = { type: 'report', allianceId: null } as const;
    expect([admin, elmR5].map((a) => canHandleTicket(a, report))).toEqual([true, false]);
  });

  it('lets the author close as well, and nobody else outside the staff', () => {
    const ticket = { type: 'report', allianceId: null, authorId: member.identityId } as const;
    expect(canCloseTicket(member, ticket)).toBe(true);
    expect(canCloseTicket(admin, ticket)).toBe(true);
    expect(canCloseTicket(elmR5, ticket)).toBe(false);
  });

  it('gives an author without Discord no overwrite: the bot and the staff roles only', () => {
    expect(
      ticketOverwrites({
        everyoneRoleId: 'everyone',
        botUserId: 'bot',
        authorDiscordId: null,
        staffRoleIds: ['r4'],
      }).map((o) => o.id),
    ).toEqual(['everyone', 'bot', 'r4']);
  });

  it('hides the channel from everyone and opens it to the bot, the author and the staff roles', () => {
    const text = maskFor('text');
    expect(
      ticketOverwrites({
        everyoneRoleId: 'everyone',
        botUserId: 'bot',
        authorDiscordId: 'u1',
        staffRoleIds: ['r4', 'r5'],
      }),
    ).toEqual([
      { id: 'everyone', type: 'role', allow: 0n, deny: P.ViewChannel | TICKET_THREADS },
      { id: 'bot', type: 'member', allow: BOT_ALLOW & text, deny: 0n },
      { id: 'u1', type: 'member', allow: AUTHOR_ALLOW, deny: 0n },
      { id: 'r4', type: 'role', allow: STAFF_ALLOW, deny: 0n },
      { id: 'r5', type: 'role', allow: STAFF_ALLOW, deny: 0n },
    ]);
    expect(AUTHOR_ALLOW & P.SendMessages).toBe(P.SendMessages);
    expect(AUTHOR_ALLOW & P.ManageMessages).toBe(0n);
    expect(STAFF_ALLOW & P.ManageMessages).toBe(P.ManageMessages);
    expect(STAFF_ALLOW & P.Connect).toBe(0n);
  });
});

interface Member {
  id: string;
  roleIds: string[];
}

/** An overwrite as Discord applies it: its deny first, then its allow. */
const apply = (bits: bigint, o?: { allow: bigint; deny: bigint }) => (o ? (bits & ~o.deny) | o.allow : bits);

/**
 * A member's permissions in a channel, in Discord's order: the server permissions of their roles, then the
 * overwrite of @everyone, then the overwrites of their roles together, then their own.
 */
function inChannel(server: bigint, overwrites: ResolvedOverwrite[], member: Member): bigint {
  const everyone = overwrites.find((o) => o.id === 'everyone');
  const roles = overwrites.filter((o) => o.type === 'role' && member.roleIds.includes(o.id));
  const fromRoles = {
    allow: roles.reduce((all, o) => all | o.allow, 0n),
    deny: roles.reduce((all, o) => all | o.deny, 0n),
  };
  const own = overwrites.find((o) => o.type === 'member' && o.id === member.id);
  return apply(apply(apply(server, everyone), fromRoles), own);
}

describe('threads in tickets', () => {
  it('lets nobody but the bot create threads or write in them, whatever the server gives', () => {
    const overwrites = ticketOverwrites({
      everyoneRoleId: 'everyone',
      botUserId: 'bot',
      authorDiscordId: 'u1',
      staffRoleIds: ['r4'],
    });
    // A user added with Add user.
    overwrites.push({ id: 'u9', type: 'member', allow: AUTHOR_ALLOW, deny: 0n });
    // The server permissions of @everyone, which the bot does not manage, can include the thread ones.
    const server = P.ViewChannel | P.SendMessages | TICKET_THREADS;
    const people: Member[] = [
      { id: 'u1', roleIds: [] },
      { id: 'u9', roleIds: [] },
      { id: 'staff', roleIds: ['r4'] },
    ];
    for (const member of people) {
      const bits = inChannel(server, overwrites, member);
      expect(bits & (P.ViewChannel | P.SendMessages)).toBe(P.ViewChannel | P.SendMessages);
      expect(bits & TICKET_THREADS).toBe(0n);
    }
    expect(inChannel(server, overwrites, { id: 'bot', roleIds: [] }) & TICKET_THREADS).toBe(TICKET_THREADS);
    expect(TICKET_THREADS).toBe(P.CreatePublicThreads | P.CreatePrivateThreads | P.SendMessagesInThreads);
  });
});

describe('transcriptChannelKey', () => {
  it('sends applications and alliance support to #ticket-logs, everything else to #bot-log', () => {
    expect(transcriptChannelKey({ type: 'application', allianceId: 1 })).toBe('ticket-logs');
    expect(transcriptChannelKey({ type: 'support', allianceId: 1 })).toBe('ticket-logs');
    expect(transcriptChannelKey({ type: 'support', allianceId: null })).toBe('bot-log');
    expect(transcriptChannelKey({ type: 'diplomacy', allianceId: null })).toBe('bot-log');
    expect(transcriptChannelKey({ type: 'report', allianceId: 1 })).toBe('bot-log');
    expect(transcriptChannelKey({ type: 'report', allianceId: null })).toBe('bot-log');
  });
});
