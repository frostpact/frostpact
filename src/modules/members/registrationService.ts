import { z } from 'zod';
import type { PlayerData } from '../../adapters/playerData.ts';
import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { PortalChoice } from '../portal/api/types.ts';
import type { Alliance } from '../structure/allianceRepo.ts';
import { unix } from '../structure/duration.ts';
import { structureStrings } from '../structure/strings.ts';
import { reviewCard } from './cards.ts';
import { messageLink, personOfMember, type MembersDeps } from './deps.ts';
import { parseFid, parseFurnace, parseNickname, retryAfter } from './rules.ts';
import { membersStrings as s } from './strings.ts';
import type { AccountData } from './types.ts';

export const PENDING_REMINDER_JOB = 'members.pending_reminder';
export const PENDING_REMINDER_MS = 48 * 60 * 60 * 1000;
const LOOKUP_TTL_MS = 15 * 60 * 1000;

/** `userId` (a snowflake) is the payload of the reminders queued before the identities: they keep working. */
const reminderSchema = z.union([
  z.object({ identityId: z.string(), requestedAt: z.string() }),
  z.object({ userId: z.string(), requestedAt: z.string() }),
]);

type Via = 'discord' | 'portal';

export type StartResult =
  | { kind: 'confirm'; fid: string; player: PlayerData }
  | { kind: 'manual'; fid: string; reason: 'not_found' | 'unavailable' };

/** Registration requests: checks, lookup, the card for the staff and its reminder. */
export class RegistrationService {
  private readonly deps: MembersDeps;
  /** Lookups waiting for "Yes, that's me". Only an optimisation: after a restart the player is looked up again. */
  private readonly lookups = new Map<string, { player: PlayerData; at: number }>();
  /** Users whose request is being sent: a second click meanwhile gets "already pending" instead of a second card. */
  private readonly submitting = new Set<IdentityId>();

  constructor(deps: MembersDeps) {
    this.deps = deps;
  }

  async start(
    identityId: IdentityId,
    allianceId: number,
    fidInput: string,
    now = new Date(),
  ): Promise<StartResult> {
    return this.lookup(identityId, allianceId, fidInput, 'discord', now);
  }

  /** The checks and the lookup of a request from the portal; `identityId` is null when nobody is signed in. */
  async portalLookup(
    identityId: IdentityId | null,
    allianceId: number,
    fidInput: string,
    now = new Date(),
  ): Promise<StartResult> {
    return this.lookup(identityId, allianceId, fidInput, 'portal', now);
  }

  /** The request of a person from the portal, with the data they confirmed or typed. */
  async portalSubmit(
    identityId: IdentityId,
    allianceId: number,
    fidInput: string,
    choice: PortalChoice,
    now = new Date(),
  ): Promise<{ allianceTag: string }> {
    return choice.kind === 'found'
      ? this.found(identityId, allianceId, fidInput, 'portal', now)
      : this.typed(identityId, allianceId, fidInput, choice, 'portal', now);
  }

  private async lookup(
    identityId: IdentityId | null,
    allianceId: number,
    fidInput: string,
    via: Via,
    now: Date,
  ): Promise<StartResult> {
    const fid = parseFid(fidInput);
    await this.checkCanRequest(identityId, allianceId, fid, via, now);
    const result = await this.deps.provider.lookup(fid);
    if (result.status === 'found') {
      this.remember(fid, result.player, now);
      return { kind: 'confirm', fid, player: result.player };
    }
    if (result.status === 'unavailable') {
      this.deps.logger.warn({ reason: result.reason }, 'player lookup unavailable');
    }
    return { kind: 'manual', fid, reason: result.status };
  }

  async confirm(
    identityId: IdentityId,
    allianceId: number,
    fidInput: string,
    now = new Date(),
  ): Promise<{ allianceTag: string }> {
    return this.found(identityId, allianceId, fidInput, 'discord', now);
  }

  async submitManual(
    identityId: IdentityId,
    allianceId: number,
    fidInput: string,
    input: { nickname: string; furnace: string },
    now = new Date(),
  ): Promise<{ allianceTag: string }> {
    return this.typed(identityId, allianceId, fidInput, input, 'discord', now);
  }

  private async found(
    identityId: IdentityId,
    allianceId: number,
    fidInput: string,
    via: Via,
    now: Date,
  ): Promise<{ allianceTag: string }> {
    const fid = parseFid(fidInput);
    let player = this.recall(fid, now);
    if (!player) {
      const result = await this.deps.provider.lookup(fid);
      if (result.status !== 'found')
        throw new UserFacingError(s.lookupExpired, { key: ERROR_KEYS.lookupExpired });
      player = result.player;
    }
    return this.submit(
      identityId,
      allianceId,
      {
        fid,
        nickname: player.nickname,
        furnaceLevel: player.furnaceLevel,
        kid: player.kid,
        ingameAllianceTag: player.allianceTag,
        ingameRank: player.allianceRank,
        dataSource: 'whiteoutstats',
      },
      via,
      now,
    );
  }

  private async typed(
    identityId: IdentityId,
    allianceId: number,
    fidInput: string,
    input: { nickname: string; furnace: string },
    via: Via,
    now: Date,
  ): Promise<{ allianceTag: string }> {
    const data: AccountData = {
      fid: parseFid(fidInput),
      nickname: parseNickname(input.nickname),
      furnaceLevel: parseFurnace(input.furnace),
      kid: null,
      ingameAllianceTag: null,
      ingameRank: null,
      dataSource: 'manual',
    };
    return this.submit(identityId, allianceId, data, via, now);
  }

  /** Job `members.pending_reminder`: pings the R4s if the same request is still waiting. */
  async handlePendingReminder(payload: unknown): Promise<void> {
    const parsed = reminderSchema.parse(payload);
    const identityId = await this.deps.identities.resolveArg(
      'identityId' in parsed ? parsed.identityId : parsed.userId,
    );
    if (identityId === null) return;
    const { requestedAt } = parsed;
    const member = await this.deps.repo.get(identityId);
    if (member?.status !== 'pending' || member.requestedAt.toISOString() !== requestedAt) return;
    const channelId = await this.deps.setup.channelId('staff', member.allianceId);
    if (!channelId) return;
    const r4 = await this.deps.setup.roleId('r4', member.allianceId);
    const link = member.reviewMessageId
      ? messageLink(this.deps.guildId, channelId, member.reviewMessageId)
      : null;
    await this.deps.gateway().sendMessage(channelId, {
      content: s.pendingReminder(r4, await this.deps.identities.discordText(personOfMember(member)), link),
      allowedMentions: { roles: r4 ? [r4] : [] },
    });
  }

  private async checkCanRequest(
    identityId: IdentityId | null,
    allianceId: number,
    fid: string,
    via: Via,
    now: Date,
  ): Promise<Alliance> {
    const alliance = Number.isInteger(allianceId) ? await this.deps.alliances.findById(allianceId) : null;
    if (alliance?.status !== 'active')
      throw new UserFacingError(s.allianceUnavailable, { key: ERROR_KEYS.allianceUnavailable });
    const member = identityId === null ? null : await this.deps.repo.get(identityId);
    if (member?.status === 'approved')
      throw new UserFacingError(s.alreadyMember, { key: ERROR_KEYS.alreadyMember });
    if (member?.status === 'pending' && member.reviewMessageId !== null) {
      throw new UserFacingError(s.alreadyPending, { key: ERROR_KEYS.alreadyPending });
    }
    const until = member?.status === 'rejected' ? retryAfter(member.rejectedAt, now) : null;
    if (until) {
      throw new UserFacingError(s.tryAgainAfter(unix(until)), {
        key: ERROR_KEYS.tryAgainAfter,
        params: { at: until.toISOString() },
      });
    }
    const owner = await this.deps.repo.fidOwner(fid);
    if (
      owner &&
      owner.identityId !== identityId &&
      (owner.status === 'pending' || owner.status === 'approved')
    ) {
      const person = await this.deps.identities.person(owner.identityId);
      if (via === 'portal') {
        if (person?.discordUserId != null) {
          throw new UserFacingError(s.fidDiscordMember, { key: ERROR_KEYS.signInWithDiscord });
        }
        throw new UserFacingError(s.fidTakenPortal, { key: ERROR_KEYS.fidTaken });
      }
      // From Discord, the Player ID of a portal member: the member confirms it is them in the portal.
      if (owner.status === 'approved' && person?.discordUserId === null && identityId !== null) {
        const asker = await this.deps.identities.person(identityId);
        if (asker?.discordUserId) {
          await this.deps.linkRequests.request(owner.identityId, asker.discordUserId, now);
          throw new UserFacingError(s.portalMemberLink);
        }
      }
      throw new UserFacingError(s.fidTaken);
    }
    if (!(await this.deps.setup.channelId('staff', alliance.id))) {
      throw new UserFacingError(structureStrings.runSetupFirst);
    }
    return alliance;
  }

  private async submit(
    identityId: IdentityId,
    allianceId: number,
    data: AccountData,
    via: Via,
    now: Date,
  ): Promise<{ allianceTag: string }> {
    if (this.submitting.has(identityId)) {
      throw new UserFacingError(s.alreadyPending, { key: ERROR_KEYS.alreadyPending });
    }
    this.submitting.add(identityId);
    try {
      const alliance = await this.checkCanRequest(identityId, allianceId, data.fid, via, now);
      const member = await this.deps.repo.submitRequest(identityId, alliance.id, data, now);
      this.lookups.delete(data.fid);
      const channelId = await this.deps.setup.channelId('staff', alliance.id);
      if (!channelId) throw new UserFacingError(structureStrings.runSetupFirst);
      const r4RoleId = await this.deps.setup.roleId('r4', alliance.id);
      const messageId = await this.deps.gateway().sendMessage(
        channelId,
        reviewCard({
          identityId,
          who: await this.deps.identities.discordText(personOfMember(member)),
          alliance,
          account: data,
          previouslyApproved: member.previouslyApproved,
          portal: member.discordUserId === null,
          r4RoleId,
        }),
      );
      await this.deps.repo.setReviewMessage(identityId, messageId);
      await this.deps.scheduler.enqueue(PENDING_REMINDER_JOB, new Date(now.getTime() + PENDING_REMINDER_MS), {
        identityId,
        requestedAt: now.toISOString(),
      });
      // The staff of the alliance who turned the staff pushes on (the `staff` notice).
      await this.deps.notices.send(
        {
          kind: 'request.new',
          identityId,
          allianceId: alliance.id,
          allianceTag: alliance.tag,
          nickname: data.nickname,
        },
        this.deps.logger,
      );
      return { allianceTag: alliance.tag };
    } finally {
      this.submitting.delete(identityId);
    }
  }

  private remember(fid: string, player: PlayerData, now: Date): void {
    for (const [key, entry] of this.lookups) {
      if (now.getTime() - entry.at > LOOKUP_TTL_MS) this.lookups.delete(key);
    }
    this.lookups.set(fid, { player, at: now.getTime() });
  }

  private recall(fid: string, now: Date): PlayerData | null {
    const entry = this.lookups.get(fid);
    return entry && now.getTime() - entry.at <= LOOKUP_TTL_MS ? entry.player : null;
  }
}
