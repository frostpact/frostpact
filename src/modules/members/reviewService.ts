import { UserFacingError } from '../../core/errors.ts';
import { mention, type IdentityId } from '../../core/identity/types.ts';
import {
  assignableRanks,
  canAssignRank,
  isRank,
  isStaffOf,
  type Actor,
  type Rank,
} from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import type { Alliance } from '../structure/allianceRepo.ts';
import { unix } from '../structure/duration.ts';
import { bestEffort } from './bestEffort.ts';
import { reviewCard, type ReviewOutcome } from './cards.ts';
import { messageLink, personOfActor, personOfMember, type MembersDeps } from './deps.ts';
import { REJECT_COOLDOWN_MS } from './rules.ts';
import { membersStrings as s } from './strings.ts';
import type { AccountData, MemberRow } from './types.ts';
import { plain } from './ui.ts';
import { welcomeApproved } from './welcome.ts';

/**
 * The rank to preselect when approving: the rank in game when the actor may give it, else the
 * lowest one they may give; null when they may give none. Discord's Approve form and the panel's Requests use it.
 */
export function suggestedRank(ranks: readonly Rank[], ingameRank: string | null): Rank | null {
  const lowest = ranks[0];
  if (lowest === undefined) return null;
  return ingameRank !== null && isRank(ingameRank) && ranks.includes(ingameRank) ? ingameRank : lowest;
}

export interface PendingEntry {
  identityId: IdentityId;
  /** The person as a text: the mention, or the nickname for someone without Discord. */
  who: string;
  requestedAt: Date;
  link: string | null;
}

/** The staff side of a registration: approve or reject a pending request. */
export class ReviewService {
  private readonly deps: MembersDeps;

  constructor(deps: MembersDeps) {
    this.deps = deps;
  }

  /** For the Approve form: the ranks this actor may give, and the one to preselect. */
  async approvalOptions(actor: Actor, identityId: IdentityId): Promise<{ ranks: Rank[]; suggested: Rank }> {
    const member = await this.checkCanReview(actor, identityId);
    const ranks = assignableRanks(actor, member.allianceId);
    const lowest = ranks[0];
    if (!lowest) throw new UserFacingError(coreStrings.noPermission);
    const ingame = (await this.deps.repo.mainAccount(identityId))?.ingameRank ?? null;
    return { ranks, suggested: suggestedRank(ranks, ingame) ?? lowest };
  }

  async checkCanReview(actor: Actor, identityId: IdentityId): Promise<MemberRow> {
    const member = await this.deps.repo.get(identityId);
    if (member?.status !== 'pending') throw new UserFacingError(s.notPending);
    if (!isStaffOf(actor, member.allianceId) || (!actor.isAdmin && actor.identityId === identityId)) {
      throw new UserFacingError(coreStrings.noPermission);
    }
    return member;
  }

  async approve(
    actor: Actor,
    identityId: IdentityId,
    rank: Rank,
    now = new Date(),
  ): Promise<{ allianceTag: string; notes: string[] }> {
    const member = await this.checkCanReview(actor, identityId);
    if (!canAssignRank(actor, member.allianceId, rank)) throw new UserFacingError(coreStrings.noPermission);
    const alliance = await this.allianceOf(member);
    // A person without Discord (a portal member) is not in the server: nothing to check.
    const info =
      member.discordUserId === null ? null : await this.deps.gateway().getMember(member.discordUserId);
    if (member.discordUserId !== null && !info) {
      await this.deps.repo.markLeft([identityId]);
      throw new UserFacingError(s.userLeftServer);
    }
    const approved = await this.deps.repo.approve(identityId, rank, actor.identityId, now);
    if (!approved) throw new UserFacingError(s.notPending);

    const { logger } = this.deps;
    // Roles, nickname, welcome and DM, shared with /member add: the member is approved, so a failed step is a note.
    const { notes, main } = await welcomeApproved(this.deps, {
      info,
      member: approved,
      alliance,
      dm: s.dmApproved(alliance.tag, rank, this.deps.giftcodes),
    });
    const by = await this.actorText(actor);
    const who = await this.deps.identities.discordText(personOfMember(approved));
    // The card shows the notes so far; one more for the staff's answer if the card itself could not be updated.
    const cardOk = await bestEffort(logger, 'review card', () =>
      this.closeCard(approved, who, alliance, main, { kind: 'approved', by, rank, notes }),
    );
    if (!cardOk) notes.push(s.noteCardNotUpdated);
    await bestEffort(logger, 'audit', () =>
      this.deps.audit.record({
        actorId: actor.identityId,
        action: 'member.approved',
        target: mention(personOfMember(member)),
        details: { alliance: alliance.tag, rank },
        allianceId: alliance.id,
      }),
    );
    // No DM for a person without Discord: a notification of the portal, and a push if they turned pushes on.
    if (approved.discordUserId === null) {
      await this.deps.notices.send(
        { kind: 'request.approved', identityId, allianceTag: alliance.tag, rank },
        logger,
      );
    }
    return { allianceTag: alliance.tag, notes };
  }

  async reject(
    actor: Actor,
    identityId: IdentityId,
    reasonInput: string,
    now = new Date(),
  ): Promise<{ notes: string[]; who: string }> {
    const reason = reasonInput.trim();
    if (reason.length < 1 || reason.length > 300) throw new UserFacingError(s.invalidReason);
    const member = await this.checkCanReview(actor, identityId);
    const alliance = await this.allianceOf(member);
    const main = await this.deps.repo.mainAccount(identityId);
    // Read before the rejection: it deletes the accounts, and a person without Discord is named by their nickname.
    const who = await this.deps.identities.discordText(personOfMember(member));
    const rejected = await this.deps.repo.reject(identityId, reason, now);
    if (!rejected) throw new UserFacingError(s.notPending);

    const notes: string[] = [];
    const retryAt = unix(new Date(now.getTime() + REJECT_COOLDOWN_MS));
    // No private message for a person without Discord: the portal tells them, after the audit below.
    if (rejected.discordUserId !== null) {
      const discordUserId = rejected.discordUserId;
      const dm = await bestEffort(this.deps.logger, 'rejection DM', () =>
        this.deps.gateway().sendDm(discordUserId, {
          content: s.dmRejected(alliance.tag, plain(reason), retryAt),
          allowedMentions: { parse: [] },
        }),
      );
      if (!dm) notes.push(s.noteNoDm);
    }

    const by = await this.actorText(actor);
    const cardOk = await bestEffort(this.deps.logger, 'review card', () =>
      this.closeCard(rejected, who, alliance, main, { kind: 'rejected', by, reason, notes }),
    );
    if (!cardOk) notes.push(s.noteCardNotUpdated);
    // The rejection is saved: as after an approval, an audit that fails is only logged.
    await bestEffort(this.deps.logger, 'audit', () =>
      this.deps.audit.record({
        actorId: actor.identityId,
        action: 'member.rejected',
        // A person without Discord is stored by nickname: their accounts are gone, a token could not name them.
        target: rejected.discordUserId !== null ? mention(personOfMember(rejected)) : who,
        details: { alliance: alliance.tag, reason },
        allianceId: alliance.id,
      }),
    );
    if (rejected.discordUserId === null) {
      await this.deps.notices.send(
        { kind: 'request.rejected', identityId, allianceTag: alliance.tag, reason },
        this.deps.logger,
      );
    }
    return { notes, who };
  }

  async pending(actor: Actor, allianceId: number): Promise<PendingEntry[]> {
    if (!isStaffOf(actor, allianceId)) throw new UserFacingError(coreStrings.noPermission);
    const channelId = await this.deps.setup.channelId('staff', allianceId);
    const pending = await this.deps.repo.listPending(allianceId);
    return Promise.all(
      pending.map(async (m) => ({
        identityId: m.identityId,
        who: await this.deps.identities.discordText(personOfMember(m)),
        requestedAt: m.requestedAt,
        link:
          channelId && m.reviewMessageId
            ? messageLink(this.deps.guildId, channelId, m.reviewMessageId)
            : null,
      })),
    );
  }

  /** The reviewer as the card shows them: the mention, or the nickname for someone without Discord. */
  private actorText(actor: Actor): Promise<string> {
    return this.deps.identities.discordText(personOfActor(actor));
  }

  private async allianceOf(member: MemberRow): Promise<Alliance> {
    const alliance = await this.deps.alliances.findById(member.allianceId);
    if (!alliance) throw new Error(`alliance ${member.allianceId} not found`);
    return alliance;
  }

  /** Shows the outcome on the review card. False when the card could not be updated; true also when there is none. */
  private async closeCard(
    member: MemberRow,
    who: string,
    alliance: Alliance,
    account: AccountData | null,
    outcome: ReviewOutcome,
  ): Promise<boolean> {
    const channelId = await this.deps.setup.channelId('staff', member.allianceId);
    const messageId = member.reviewMessageId;
    if (!channelId || !messageId) return true;
    const r4RoleId = await this.deps.setup.roleId('r4', member.allianceId);
    const payload = reviewCard(
      {
        identityId: member.identityId,
        who,
        alliance,
        account,
        previouslyApproved: member.previouslyApproved,
        portal: member.discordUserId === null,
        r4RoleId,
      },
      outcome,
    );
    return bestEffort(this.deps.logger, 'review card update', () =>
      this.deps.gateway().editMessage(channelId, messageId, payload),
    );
  }
}
