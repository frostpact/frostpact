import { UserFacingError } from '../../core/errors.ts';
import { mention, type IdentityId } from '../../core/identity/types.ts';
import { assignableRanks, canAssignRank, isRank, type Actor, type Rank } from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import { bestEffort } from '../members/bestEffort.ts';
import { personById, personOfActor } from '../members/deps.ts';
import type { ReviewService } from '../members/reviewService.ts';
import { NICKNAME_MAX, parseNickname } from '../members/rules.ts';
import { membersStrings } from '../members/strings.ts';
import type { AccountData } from '../members/types.ts';
import type { TicketsDeps } from './deps.ts';
import { notice, ticketName } from './render.ts';
import { ticketsStrings as s } from './strings.ts';
import type { TicketService } from './ticketService.ts';
import type { AcceptForm, ApplicationForm, TicketRow } from './types.ts';

interface Application {
  ticket: TicketRow;
  form: ApplicationForm;
  allianceId: number;
}

/**
 * Accept & register: the approval inside the application ticket, with the data of its form.
 * No card in #{tag}-staff and no 48-hour reminder; the 24-hour block after a rejection does not apply.
 */
export class AcceptService {
  private readonly deps: TicketsDeps;
  private readonly tickets: TicketService;
  private readonly review: ReviewService;

  constructor(deps: TicketsDeps, tickets: TicketService, review: ReviewService) {
    this.deps = deps;
    this.tickets = tickets;
    this.review = review;
  }

  /** For the form: the ranks this actor may give, the one in game when allowed (else the lowest), the nickname. */
  async form(actor: Actor, ticketId: number): Promise<AcceptForm> {
    const { ticket, form, allianceId } = await this.application(actor, ticketId);
    await this.checkApplicant(ticket.authorId);
    const ranks = assignableRanks(actor, allianceId);
    const lowest = ranks[0];
    if (!lowest) throw new UserFacingError(coreStrings.noPermission);
    const ingame = form.player?.allianceRank ?? '';
    return {
      ranks,
      suggested: isRank(ingame) && ranks.includes(ingame) ? ingame : lowest,
      nickname: form.player ? null : form.discordName.slice(0, NICKNAME_MAX),
    };
  }

  async accept(
    actor: Actor,
    ticketId: number,
    rank: Rank,
    nicknameInput: string,
    now = new Date(),
  ): Promise<{ who: string; allianceTag: string; notes: string[] }> {
    const { ticket, form, allianceId } = await this.application(actor, ticketId);
    if (!canAssignRank(actor, allianceId, rank)) throw new UserFacingError(coreStrings.noPermission);
    if ((await this.deps.alliances.findById(allianceId))?.status !== 'active') {
      throw new UserFacingError(s.allianceInactive);
    }
    const gw = this.deps.gateway();
    const author = await personById(this.deps, ticket.authorId);
    // An application is opened from Discord, so its author has it; one without is not in the server to check.
    if (author.discordUserId !== null && !(await gw.getMember(author.discordUserId))) {
      throw new UserFacingError(membersStrings.userLeftServer);
    }
    await this.checkApplicant(ticket.authorId);
    const owner = await this.deps.members.fidOwner(form.fid);
    if (
      owner &&
      owner.identityId !== ticket.authorId &&
      (owner.status === 'pending' || owner.status === 'approved')
    ) {
      throw new UserFacingError(
        s.fidTakenStaff(
          await this.deps.identities.discordText(await personById(this.deps, owner.identityId)),
        ),
      );
    }
    const p = form.player;
    const data: AccountData = p
      ? {
          fid: form.fid,
          nickname: p.nickname,
          furnaceLevel: p.furnaceLevel,
          kid: p.kid,
          ingameAllianceTag: p.allianceTag,
          ingameRank: p.allianceRank,
          dataSource: 'whiteoutstats',
        }
      : {
          fid: form.fid,
          nickname: parseNickname(nicknameInput),
          furnaceLevel: form.furnaceLevel,
          kid: null,
          ingameAllianceTag: null,
          ingameRank: null,
          dataSource: 'manual',
        };
    // A request without a card: approve() needs a pending member, and a second click finds it approved.
    await this.deps.members.submitRequest(ticket.authorId, allianceId, data, now);
    const result = await this.review.approve(actor, ticket.authorId, rank, now);
    const by = await this.deps.identities.discordText(personOfActor(actor));
    await bestEffort(this.deps.logger, 'ticket accept notice', () =>
      gw.sendMessage(ticket.channelId, notice(s.acceptedNotice(rank, by))),
    );
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'ticket.accept',
      target: ticketName(ticket),
      details: { member: mention(author), alliance: result.allianceTag, rank },
      allianceId: ticket.allianceId,
    });
    return { who: await this.deps.identities.discordText(author), ...result };
  }

  private async application(actor: Actor, ticketId: number): Promise<Application> {
    const ticket = await this.tickets.handled(actor, ticketId);
    if (ticket.form.type !== 'application' || ticket.allianceId === null) {
      throw new UserFacingError(s.notApplication);
    }
    return { ticket, form: ticket.form, allianceId: ticket.allianceId };
  }

  /** Approved (in any alliance) or waiting with a card in #{tag}-staff: not from here. */
  private async checkApplicant(identityId: IdentityId): Promise<void> {
    const member = await this.deps.members.get(identityId);
    if (member?.status === 'approved') {
      const alliance = await this.deps.alliances.findById(member.allianceId);
      throw new UserFacingError(s.acceptAlreadyMember(await this.who(identityId), alliance?.tag ?? '?'));
    }
    if (member?.status === 'pending' && member.reviewMessageId !== null) {
      throw new UserFacingError(s.acceptPending(await this.who(identityId)));
    }
  }

  private async who(identityId: IdentityId): Promise<string> {
    return this.deps.identities.discordText(await personById(this.deps, identityId));
  }
}
