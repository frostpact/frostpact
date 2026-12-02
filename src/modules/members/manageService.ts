import { UserFacingError } from '../../core/errors.ts';
import { mention, type IdentityId } from '../../core/identity/types.ts';
import {
  canActOnMember,
  canAssignDiplomat,
  canChangeRank,
  type Actor,
  type Rank,
} from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import type { Alliance } from '../structure/allianceRepo.ts';
import { structureStrings } from '../structure/strings.ts';
import { bestEffort } from './bestEffort.ts';
import { personById, personOfActor, personOfMember, type MembersDeps } from './deps.ts';
import { discordNickname } from './rules.ts';
import { membersStrings as s } from './strings.ts';
import type { MemberRow } from './types.ts';

/** What the staff can do to an approved member. */
export class ManageService {
  private readonly deps: MembersDeps;

  constructor(deps: MembersDeps) {
    this.deps = deps;
  }

  async changeRank(actor: Actor, identityId: IdentityId, rank: Rank): Promise<void> {
    const member = await this.approved(identityId);
    if (!canChangeRank(actor, member, rank)) throw new UserFacingError(coreStrings.noPermission);
    if (member.rank === rank) throw new UserFacingError(s.rankUnchanged(rank));
    await this.deps.repo.setRank(identityId, rank);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'member.rank',
      target: mention(personOfMember(member)),
      details: { from: member.rank, to: rank },
      allianceId: member.allianceId,
    });
    // A person without Discord (a portal member) has no roles to change.
    if (member.discordUserId !== null) await this.deps.roles.apply(member.discordUserId, { ...member, rank });
  }

  async transfer(actor: Actor, identityId: IdentityId, tag: string): Promise<Alliance> {
    const member = await this.approved(identityId);
    if (!canActOnMember(actor, member)) throw new UserFacingError(coreStrings.noPermission);
    const wanted = tag.trim().toUpperCase();
    const to = await this.deps.alliances.findByTag(wanted);
    if (to?.status !== 'active') throw new UserFacingError(structureStrings.allianceNotFound(wanted));
    if (to.id === member.allianceId) throw new UserFacingError(s.sameAlliance);
    const from = await this.deps.alliances.findById(member.allianceId);
    await this.deps.repo.transfer(identityId, to.id);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'member.transferred',
      target: mention(personOfMember(member)),
      details: { from: from?.tag ?? '?', to: to.tag },
      // The alliance the member leaves; the one they join sees the row through `to`.
      allianceId: member.allianceId,
    });
    const { discordUserId } = member;
    // No roles or nickname to change for a person without Discord.
    if (discordUserId !== null) {
      await this.deps.roles.apply(discordUserId, { ...member, allianceId: to.id, rank: 'R1' });
    }

    const gw = this.deps.gateway();
    const { logger } = this.deps;
    const main = await this.deps.repo.mainAccount(identityId);
    if (main && discordUserId !== null) {
      await bestEffort(logger, 'nickname', () =>
        gw.setNickname(discordUserId, discordNickname(to.tag, main.nickname)),
      );
    }
    const staff = await this.deps.setup.channelId('staff', to.id);
    const r4 = await this.deps.setup.roleId('r4', to.id);
    if (staff) {
      await bestEffort(logger, 'transfer notice', async () =>
        gw.sendMessage(staff, {
          content: s.transferNotice(
            r4,
            await this.deps.identities.discordText(personOfMember(member)),
            from?.tag ?? '?',
            to.tag,
            await this.deps.identities.discordText(personOfActor(actor)),
          ),
          allowedMentions: { roles: r4 ? [r4] : [] },
        }),
      );
    }
    return to;
  }

  async removeFromAlliance(actor: Actor, identityId: IdentityId): Promise<void> {
    const member = await this.approved(identityId);
    if (!canActOnMember(actor, member)) throw new UserFacingError(coreStrings.noPermission);
    await this.deps.repo.markLeft([identityId]);
    const alliance = await this.deps.alliances.findById(member.allianceId);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'member.removed',
      target: mention(personOfMember(member)),
      details: { alliance: alliance?.tag ?? '?' },
      allianceId: member.allianceId,
    });
    // The portal sessions end with the membership; a failure only goes to the log.
    await bestEffort(this.deps.logger, 'portal sessions', () =>
      this.deps.portalSessions.revokeIdentity(identityId),
    );
    // No roles or nickname to take back from a person without Discord.
    const { discordUserId } = member;
    if (discordUserId !== null) {
      await this.deps.roles.apply(discordUserId, { ...member, status: 'left' });
      await bestEffort(this.deps.logger, 'nickname reset', () =>
        this.deps.gateway().setNickname(discordUserId, null),
      );
    }
  }

  /** Any user of the server but a bot, member or not, of any alliance: /member diplomat and the panel. */
  async setDiplomat(actor: Actor, discordUserId: string, on: boolean): Promise<void> {
    if (!canAssignDiplomat(actor)) throw new UserFacingError(coreStrings.noPermission);
    const roleId = await this.deps.setup.roleId('diplomat', null);
    if (!roleId) throw new UserFacingError(structureStrings.runSetupFirst);
    const gw = this.deps.gateway();
    const target = await gw.getMember(discordUserId);
    if (!target) throw new UserFacingError(s.userNotInServer);
    if (target.bot) throw new UserFacingError(s.diplomatBot);
    if (on) await gw.addRoles(discordUserId, [roleId]);
    else await gw.removeRoles(discordUserId, [roleId]);
    // A Diplomat of another alliance or state is no member: the row is the Admins'.
    const identityId = await this.deps.identities.forDiscord(discordUserId);
    const member = await this.deps.repo.get(identityId);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: on ? 'member.diplomat_added' : 'member.diplomat_removed',
      target: mention({ id: identityId, discordUserId }),
      allianceId: member?.status === 'approved' ? member.allianceId : null,
    });
  }

  private async approved(identityId: IdentityId): Promise<MemberRow> {
    const member = await this.deps.repo.get(identityId);
    if (member?.status !== 'approved') {
      const person = await personById(this.deps, identityId);
      throw new UserFacingError(s.notAMember(await this.deps.identities.discordText(person)));
    }
    return member;
  }
}
