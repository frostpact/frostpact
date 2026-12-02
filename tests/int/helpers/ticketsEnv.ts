import { PermissionFlagsBits as P } from 'discord.js';
import type { Db } from '../../../src/core/db/client.ts';
import { members, playerAccounts } from '../../../src/core/db/schema.ts';
import type { Notice } from '../../../src/core/notices.ts';
import type { Person } from '../../../src/core/identity/types.ts';
import type { Actor, Rank } from '../../../src/core/permissions.ts';
import { ReviewService } from '../../../src/modules/members/reviewService.ts';
import { AcceptService } from '../../../src/modules/tickets/acceptService.ts';
import { CloseService } from '../../../src/modules/tickets/closeService.ts';
import type { TicketsDeps } from '../../../src/modules/tickets/deps.ts';
import { TicketParticipants } from '../../../src/modules/tickets/participants.ts';
import { TicketRepo } from '../../../src/modules/tickets/ticketRepo.ts';
import { INACTIVITY_JOB, TicketService } from '../../../src/modules/tickets/ticketService.ts';
import type { OpenInput } from '../../../src/modules/tickets/types.ts';
import { portalPerson } from '../../helpers/people.ts';
import { membersEnv } from './membersEnv.ts';
import { actorOf, moderatorOf } from './structureEnv.ts';

export const HOUR = 3_600_000;
export const NOW = new Date('2026-12-01T10:00:00Z');
export const plus = (at: Date, ms: number) => new Date(at.getTime() + ms);

export const supportInput: OpenInput = {
  type: 'support',
  topic: 'Nickname',
  description: 'My name is wrong',
};

/**
 * membersEnv (ELM main, ABC academy) with the tickets services on a scheduler driven by the tests.
 * New messages get the time of a test clock, so the inactivity check can be tested.
 */
export async function ticketsEnv(db: Db) {
  const e = await membersEnv(db);
  let clock = NOW;
  e.gw.now = () => clock;
  const ticketRepo = new TicketRepo(db);
  // What the tickets services tell the portal: the tests read it.
  const told: Notice[] = [];
  e.deps.notices.on('test', async (n) => void told.push(n));
  const ticketDeps: TicketsDeps = {
    repo: ticketRepo,
    participants: new TicketParticipants(db),
    members: e.members,
    provider: e.provider,
    alliances: e.repo,
    setup: e.setup,
    gateway: () => e.gw,
    audit: e.audit,
    identities: e.identities,
    scheduler: e.scheduler,
    logger: e.logger,
    adminRoleId: 'admin',
    notices: e.deps.notices,
  };
  const tickets = new TicketService(ticketDeps);
  e.scheduler.register(INACTIVITY_JOB, (payload, job) => tickets.handleInactivity(payload, job.now));
  const category = (await e.setup.categoryId('tickets', null)) ?? '';
  return {
    ...e,
    ticketRepo,
    ticketDeps,
    told,
    tickets,
    close: new CloseService(ticketDeps, tickets),
    accept: new AcceptService(ticketDeps, tickets, new ReviewService(e.deps)),
    category,
    admin: actorOf(0, null, 'admin', true),
    /** A user in the server with the Guest role, as an actor. */
    async guest(userId: string, displayName = userId) {
      e.gw.addMember(userId, { roleIds: [await e.role('guest', null)], displayName });
      return actorOf(0, null, userId);
    },
    /** A user in the server with the Moderator role and no alliance, as an actor. */
    async moderator(userId: string) {
      e.gw.addMember(userId, { roleIds: [await e.role('moderator', null)] });
      return moderatorOf(userId);
    },
    /** An approved member in the server with the roles of the rank, as an actor. */
    async member(userId: string, allianceId: number, rank: Rank, fid: string, displayName = userId) {
      e.gw.addMember(userId, { displayName });
      await e.approved(userId, allianceId, rank, fid);
      const level = rank === 'R5' ? 5 : rank === 'R4' ? 4 : 1;
      return actorOf(level, allianceId, userId);
    },
    /** An approved member without Discord (a portal member) with a main account, who never reaches the gateway. */
    async portalMember(name: string, allianceId: number, nickname: string) {
      const person = await portalPerson(db, name);
      await db.insert(members).values({ identityId: person.id, allianceId, status: 'approved', rank: 'R2' });
      await db.insert(playerAccounts).values({
        fid: `fid-${name}`,
        identityId: person.id,
        kind: 'main',
        nickname,
        dataSource: 'manual',
      });
      return person;
    },
    /** A portal member (no Discord) as an actor. */
    portalActor(person: Person, allianceId: number | null): Actor {
      return {
        identityId: person.id,
        discordUserId: null,
        isAdmin: false,
        isModerator: false,
        allianceId,
        level: 1,
      };
    },
    /** Sets the time given to new messages. */
    at(time: Date): void {
      clock = time;
    },
    /** Runs every job due at `time`, with the message clock at `time`. */
    async run(time: Date): Promise<void> {
      clock = time;
      for (let i = 0; i < 20; i++) if ((await e.scheduler.tick(time)) === 0) return;
      throw new Error('jobs keep coming');
    },
    /** The ids that can see a channel (overwrites allowing View Channel), sorted. */
    viewers(channelId: string): string[] {
      const channel = e.gw.channels.get(channelId);
      return (channel?.overwrites ?? [])
        .filter((o) => (o.allow & P.ViewChannel) !== 0n)
        .map((o) => o.id)
        .sort();
    },
  };
}
