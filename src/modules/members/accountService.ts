import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import { mention, type IdentityId } from '../../core/identity/types.ts';
import { coreStrings } from '../../core/strings.ts';
import { unix } from '../structure/duration.ts';
import { structureStrings } from '../structure/strings.ts';
import { bestEffort, bestEffortValue } from './bestEffort.ts';
import { personById, personOfMember, type MembersDeps } from './deps.ts';
import { applyRoles, renameMember } from './welcome.ts';
import { parseFid, parseNickname, parseState, retryAfter } from './rules.ts';
import { membersStrings as s } from './strings.ts';
import type { ProfileData } from './types.ts';

export type AddFarmResult =
  | { kind: 'added'; nickname: string; kid: number | null }
  | { kind: 'manual'; fid: string; reason: 'not_found' | 'unavailable' };

/** What a user does with their own registration, and what happens when they leave. */
export class AccountService {
  private readonly deps: MembersDeps;

  constructor(deps: MembersDeps) {
    this.deps = deps;
  }

  async becomeGuest(identityId: IdentityId): Promise<'added' | 'already'> {
    const member = await this.deps.repo.get(identityId);
    if (member?.status === 'approved')
      throw new UserFacingError(s.alreadyMember, { key: ERROR_KEYS.alreadyMember });
    const guestId = await this.deps.setup.roleId('guest', null);
    if (!guestId) throw new UserFacingError(structureStrings.runSetupFirst);
    // The Guest role is a Discord role: a person without Discord has none to get.
    const { discordUserId } = await personById(this.deps, identityId);
    if (discordUserId === null) throw new UserFacingError(coreStrings.guildOnly);
    const gw = this.deps.gateway();
    const info = await gw.getMember(discordUserId);
    if (!info) throw new UserFacingError(coreStrings.guildOnly);
    if (info.roleIds.includes(guestId)) return 'already';
    await gw.addRoles(discordUserId, [guestId]);
    return 'added';
  }

  /**
   * The roles and the nickname of an approved member who has just got their Discord account: the
   * same steps as the approval. The notes of the failed steps; nothing for a member who is not approved, has no
   * Discord or is not in the server.
   */
  async applyDiscord(identityId: IdentityId): Promise<string[]> {
    const { logger } = this.deps;
    // Every step is best effort: the link is already saved, a failed read or step is a note, never an error.
    const found = await bestEffortValue(logger, 'discord link state', async () => {
      const member = await this.deps.repo.get(identityId);
      if (member?.status !== 'approved' || member.discordUserId === null) return null;
      const info = await this.deps.gateway().getMember(member.discordUserId);
      if (!info) return null;
      return {
        member,
        info,
        discordUserId: member.discordUserId,
        alliance: await this.deps.alliances.findById(member.allianceId),
      };
    });
    if (found === undefined) return [s.noteRolesFailed, s.noteNotRenamed];
    if (found === null) return [];
    const { member, info, discordUserId, alliance } = found;
    const notes = await applyRoles(this.deps, info, member);
    const read = await bestEffortValue(logger, 'main account', () => this.deps.repo.mainAccount(identityId));
    if (read === undefined) notes.push(s.noteNoMainAccount);
    else if (read && alliance) notes.push(...(await renameMember(this.deps, discordUserId, alliance, read)));
    return notes;
  }

  async addFarm(identityId: IdentityId, fidInput: string, now = new Date()): Promise<AddFarmResult> {
    const fid = parseFid(fidInput);
    await this.checkFarm(identityId, fid);
    const result = await this.deps.provider.lookup(fid);
    if (result.status !== 'found') return { kind: 'manual', fid, reason: result.status };
    const p = result.player;
    const giftcodesOn = await this.deps.repo.addFarm(
      identityId,
      {
        fid,
        nickname: p.nickname,
        furnaceLevel: p.furnaceLevel,
        kid: p.kid,
        ingameAllianceTag: p.allianceTag,
        ingameRank: p.allianceRank,
        dataSource: 'whiteoutstats',
      },
      this.deps.maxFarmAccounts,
      now,
    );
    if (giftcodesOn) await this.announceGiftcodesOn(identityId);
    return { kind: 'added', nickname: p.nickname, kid: p.kid };
  }

  async addFarmManual(
    identityId: IdentityId,
    fidInput: string,
    input: { nickname: string; state: string },
    now = new Date(),
  ): Promise<{ nickname: string; kid: number }> {
    const fid = parseFid(fidInput);
    const nickname = parseNickname(input.nickname);
    const kid = parseState(input.state);
    await this.checkFarm(identityId, fid);
    const giftcodesOn = await this.deps.repo.addFarm(
      identityId,
      {
        fid,
        nickname,
        furnaceLevel: null,
        kid,
        ingameAllianceTag: null,
        ingameRank: null,
        dataSource: 'manual',
      },
      this.deps.maxFarmAccounts,
      now,
    );
    if (giftcodesOn) await this.announceGiftcodesOn(identityId);
    return { nickname, kid };
  }

  async removeFarm(identityId: IdentityId, fidInput: string): Promise<string> {
    const fid = fidInput.trim();
    if (await this.deps.repo.removeFarm(identityId, fid)) return fid;
    const owner = await this.deps.repo.fidOwner(fid);
    if (owner?.identityId === identityId && owner.kind === 'main')
      throw new UserFacingError(s.cannotRemoveMain, { key: ERROR_KEYS.cannotRemoveMain });
    throw new UserFacingError(s.accountNotFound, { key: ERROR_KEYS.accountNotFound });
  }

  /**
   * Gift codes start on for new accounts (MemberRepo); only approved members turn them on (checked by the update itself); anyone registered
   * turns them off. When nothing changed, the member is read only to say why. Turned on: the other modules hear it.
   */
  async setGiftcodes(identityId: IdentityId, enabled: boolean, fid?: string): Promise<number> {
    const updated = await this.deps.repo.setGiftcodes(identityId, enabled, fid?.trim());
    if (updated > 0) {
      if (enabled) await this.announceGiftcodesOn(identityId);
      return updated;
    }
    if (enabled) {
      const member = await this.deps.repo.get(identityId);
      if (!member) throw new UserFacingError(s.notRegistered);
      if (member.status !== 'approved')
        throw new UserFacingError(s.onlyMembers, { key: ERROR_KEYS.onlyMembers });
    }
    throw new UserFacingError(
      fid === undefined ? s.notRegistered : s.accountNotFound,
      fid === undefined ? undefined : { key: ERROR_KEYS.accountNotFound },
    );
  }

  async unregister(identityId: IdentityId, now = new Date()): Promise<void> {
    const member = await this.deps.repo.get(identityId);
    if (!member) throw new UserFacingError(s.notRegistered);
    if (member.status === 'rejected') {
      const until = retryAfter(member.rejectedAt, now);
      if (until)
        throw new UserFacingError(s.unregisterRejected(unix(until)), {
          key: ERROR_KEYS.unregisterRejected,
          params: { at: until.toISOString() },
        });
    }
    const { logger } = this.deps;
    // The other modules delete their data first. If one fails the registration is kept (and logged in the audit
    // channel), so the user can run this again.
    const failed = await this.deps.userData.erase(identityId, logger);
    if (failed.length > 0) {
      await this.deps.audit.record({
        actorId: identityId,
        action: 'member.erase_failed',
        target: mention(personOfMember(member)),
        details: { modules: failed.join(', ') },
        allianceId: member.allianceId,
      });
      throw new UserFacingError(s.eraseFailed, { key: ERROR_KEYS.eraseFailed });
    }
    // The target is named before the deletion, which takes the nickname that names a person without Discord (stored
    // by that nickname for the same reason).
    const target =
      member.discordUserId !== null
        ? mention(personOfMember(member))
        : await this.deps.identities.discordText(personOfMember(member));
    await this.deps.repo.deleteMember(identityId);
    // A request that was already on its way may have written something between the erasers and the deletion: the
    // erasers delete by identity and can run again. A failure here is only logged (the registration is gone).
    const late = await this.deps.userData.erase(identityId, logger);
    if (late.length > 0) logger.warn({ modules: late }, 'could not erase user data after the deletion');
    // A person without Discord has no roles or nickname in the server to take back.
    const { discordUserId } = member;
    if (discordUserId !== null) {
      await bestEffort(logger, 'role removal', () => this.deps.roles.apply(discordUserId, null));
      if (member.status === 'approved') {
        await bestEffort(logger, 'nickname reset', () =>
          this.deps.gateway().setNickname(discordUserId, null),
        );
      }
    }
    // The alliance of the row read before the deletion: its staff sees that the member left the bot.
    // The actor is the person: named as the target, read before the deletion took their nickname away.
    await this.deps.audit.record(
      { actorId: identityId, action: 'member.unregistered', target, allianceId: member.allianceId },
      { actorName: target },
    );
  }

  /** Discord `guildMemberRemove`. */
  async handleLeave(identityId: IdentityId): Promise<void> {
    const member = await this.deps.repo.get(identityId);
    if (!member || (member.status !== 'approved' && member.status !== 'pending')) return;
    await this.deps.repo.markLeft([identityId]);
    if (member.status !== 'approved') return;
    const alliance = await this.deps.alliances.findById(member.allianceId);
    await this.deps.audit.record({
      actorId: null,
      action: 'member.left',
      target: mention(personOfMember(member)),
      details: { alliance: alliance?.tag ?? '?' },
      allianceId: member.allianceId,
    });
  }

  async profile(identityId: IdentityId): Promise<ProfileData | null> {
    const member = await this.deps.repo.get(identityId);
    if (!member) return null;
    const alliance = await this.deps.alliances.findById(member.allianceId);
    return {
      identityId,
      member,
      allianceTag: alliance?.tag ?? null,
      accounts: await this.deps.repo.accounts(identityId),
      sections: await this.deps.profileSections.fields(identityId, this.deps.logger),
    };
  }

  /** The other modules hear that these accounts take gift codes; a failing listener is only logged (AccountEvents). */
  private async announceGiftcodesOn(identityId: IdentityId): Promise<void> {
    await this.deps.accountEvents.giftcodesOn(identityId, this.deps.logger);
  }

  private async checkFarm(identityId: IdentityId, fid: string): Promise<void> {
    const member = await this.deps.repo.get(identityId);
    if (member?.status !== 'approved')
      throw new UserFacingError(s.onlyMembers, { key: ERROR_KEYS.onlyMembers });
    const owner = await this.deps.repo.fidOwner(fid);
    if (owner?.identityId === identityId)
      throw new UserFacingError(s.fidAlreadyYours, { key: ERROR_KEYS.fidAlreadyYours });
    if (owner && (owner.status === 'pending' || owner.status === 'approved'))
      throw new UserFacingError(s.fidTaken, { key: ERROR_KEYS.farmTaken });
    const farms = (await this.deps.repo.accounts(identityId)).filter((a) => a.kind === 'farm').length;
    if (farms >= this.deps.maxFarmAccounts)
      throw new UserFacingError(s.tooManyFarms(this.deps.maxFarmAccounts), {
        key: ERROR_KEYS.tooManyFarms,
        params: { max: this.deps.maxFarmAccounts },
      });
  }
}
