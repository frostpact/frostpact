import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { AuditLog } from '../../core/audit.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { Logger } from '../../core/logger.ts';
import type { Notices } from '../../core/notices.ts';
import type { IdentityRepo } from '../../core/identity/identityRepo.ts';
import type { IdentityLinkRequests } from '../../core/identity/linkRequests.ts';
import { mention, type IdentityId } from '../../core/identity/types.ts';
import { canActOnMember, type Actor } from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import type { AccountService } from '../members/accountService.ts';
import type { MemberRepo } from '../members/memberRepo.ts';
import { membersStrings } from '../members/strings.ts';
import type { PortalLinkRequest } from './api/types.ts';
import { portalStrings } from './strings.ts';

export interface DiscordLinkDeps {
  requests: IdentityLinkRequests;
  identities: IdentityRepo;
  members: MemberRepo;
  accounts: AccountService;
  audit: AuditLog;
  gateway: () => GuildGateway;
  notices: Notices;
  logger: Logger;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A member of the portal takes their Discord account, from the portal or from the staff. */
export class DiscordLinkService {
  private readonly deps: DiscordLinkDeps;

  constructor(deps: DiscordLinkDeps) {
    this.deps = deps;
  }

  async pending(identityId: IdentityId, now = new Date()): Promise<PortalLinkRequest | null> {
    const open = await this.deps.requests.open(identityId, now);
    if (!open) return null;
    // A user who has left the server cannot be linked: no request to show.
    const info = await this.deps.gateway().getMember(open.discordUserId);
    if (!info) return null;
    return {
      id: open.id,
      discordName: info.displayName,
      discordUsername: info.username,
      expiresAt: open.expiresAt.toISOString(),
    };
  }

  async answer(identityId: IdentityId, requestId: string, confirm: boolean, now = new Date()): Promise<void> {
    const snowflake = UUID.test(requestId) ? await this.deps.requests.take(requestId, identityId, now) : null;
    if (snowflake === null) {
      throw new UserFacingError(portalStrings.linkRequestGone, { key: ERROR_KEYS.linkRequestGone });
    }
    if (!confirm) return;
    // The request is used up either way. A user who left the server is not linked: their session would end at once
    // (not_in_server).
    if (!(await this.deps.gateway().getMember(snowflake))) {
      throw new UserFacingError(portalStrings.linkRequestGone, { key: ERROR_KEYS.linkRequestGone });
    }
    await this.attach({ identityId }, identityId, snowflake);
  }

  /** The staff links a member they can act on, after recognising them. */
  async link(actor: Actor, identityId: IdentityId, discordUserId: string): Promise<string[]> {
    const member = await this.deps.members.get(identityId);
    if (!member || !canActOnMember(actor, { identityId, allianceId: member.allianceId, rank: member.rank })) {
      throw new UserFacingError(coreStrings.noPermission);
    }
    const info = await this.deps.gateway().getMember(discordUserId);
    if (!info) throw new UserFacingError(membersStrings.userNotInServer);
    const { linked, notes } = await this.attach(actor, identityId, discordUserId);
    await this.deps.requests.deleteFor(identityId);
    // The staff did it, not the person: the portal tells them, once (not for `already`).
    if (linked) {
      await this.deps.notices.send(
        {
          kind: 'portal.discordLinked',
          identityId,
          discordName: info.displayName,
          discordUsername: info.username,
        },
        this.deps.logger,
      );
    }
    return notes;
  }

  private async attach(
    actor: { identityId: IdentityId },
    identityId: IdentityId,
    discordUserId: string,
  ): Promise<{ linked: boolean; notes: string[] }> {
    const outcome = await this.deps.identities.linkDiscord(identityId, discordUserId);
    if (outcome === 'conflict') {
      throw new UserFacingError(portalStrings.discordTaken, { key: ERROR_KEYS.discordTaken });
    }
    if (outcome === 'has_discord') throw new UserFacingError(portalStrings.hasDiscord);
    if (outcome === 'linked') {
      // The tickets the person reached without Discord need the permission of Discord now. Before the
      // audit: the open streams read the person again when the audit is published, and must find the permission there.
      await this.deps.notices.send(
        { kind: 'portal.discordAttached', identityId, discordUserId },
        this.deps.logger,
      );
      // The audit comes before the roles and the nickname, which are best effort and may fail after the link is saved.
      const member = await this.deps.members.get(identityId);
      await this.deps.audit.record(
        {
          actorId: actor.identityId,
          action: 'portal.discord.linked',
          target: mention({ id: identityId, discordUserId }),
          allianceId: member?.allianceId ?? null,
        },
        { subject: identityId },
      );
    }
    return { linked: outcome === 'linked', notes: await this.deps.accounts.applyDiscord(identityId) };
  }
}
