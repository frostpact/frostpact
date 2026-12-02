import { z } from 'zod';
import type { PlayerData } from '../../adapters/playerData.ts';
import { previewOwner } from '../../core/actor.ts';
import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { MemberInfo } from '../../core/gateway/types.ts';
import { mention, type IdentityId } from '../../core/identity/types.ts';
import { canAssignRank, canUsePanel, isStaffOf, type Actor, type Rank } from '../../core/permissions.ts';
import type { SessionStore } from '../../core/sessions.ts';
import { coreStrings } from '../../core/strings.ts';
import { portalStrings } from '../portal/strings.ts';
import type { Alliance } from '../structure/allianceRepo.ts';
import { structureStrings } from '../structure/strings.ts';
import { bestEffort } from './bestEffort.ts';
import { personOfMember, type MembersDeps } from './deps.ts';
import { parseFid, parseFurnace, parseNickname } from './rules.ts';
import { membersStrings as s } from './strings.ts';
import type { AccountData, MemberRow } from './types.ts';
import { plain } from './ui.ts';
import { welcomeApproved } from './welcome.ts';

/** The session of a /member add preview: only its author can use it, for 15 idle minutes (SESSION_TTL_MS). */
export const ADD_SESSION_KIND = 'member-add';

const accountSchema = z.object({
  fid: z.string(),
  nickname: z.string(),
  furnaceLevel: z.number().int().nullable(),
  kid: z.number().int().nullable(),
  ingameAllianceTag: z.string().nullable(),
  ingameRank: z.string().nullable(),
  dataSource: z.enum(['whiteoutstats', 'manual']),
});

const stateSchema = z.object({
  /** The snowflake of the user; null for a player without Discord (a portal member). */
  userId: z.string().nullable(),
  allianceId: z.number().int(),
  allianceTag: z.string(),
  rank: z.enum(['R1', 'R2', 'R3', 'R4', 'R5']),
  fid: z.string(),
  /** Null until the details are known: looked up, or entered by hand. */
  account: accountSchema.nullable(),
});

type AddState = z.infer<typeof stateSchema>;

export interface AddInput {
  /** The Discord user to register; null: a player without Discord, who gets a personal link to the portal. */
  userId: string | null;
  /** The player_id option as typed. */
  fid: string;
  rank: Rank;
  /** The alliance option; null: the author's alliance. */
  allianceTag: string | null;
}

interface PreviewBase {
  sessionId: string;
  userId: string | null;
  allianceTag: string;
  rank: Rank;
}

/** What the private reply shows: the player found, the details entered by hand, or the offer to enter them. */
export type AddPreview =
  | (PreviewBase & { kind: 'found'; player: PlayerData })
  | (PreviewBase & { kind: 'manual'; fid: string; nickname: string; furnaceLevel: number | null })
  | { kind: 'missing'; sessionId: string; fid: string; reason: 'not_found' | 'unavailable' };

export interface AddResult {
  /** The snowflake of the user added; null for a player without Discord. */
  userId: string | null;
  identityId: IdentityId;
  allianceTag: string;
  rank: Rank;
  /** From welcomeApproved: one line per failed step. */
  notes: string[];
}

/**
 * The private message of a player the staff registered: sent on Confirm, and shown in the preview of the web panel
 * before it, so both say the same.
 */
export function addedDm(
  tag: string,
  rank: Rank,
  account: Pick<AccountData, 'nickname' | 'fid'>,
  giftcodes: boolean,
): string {
  return s.dmAdded(tag, rank, plain(account.nickname), account.fid, giftcodes);
}

/** /member add: the staff registers a player who is already in the server, approved at once. */
export class MemberAddService {
  private readonly deps: MembersDeps;
  private readonly sessions: SessionStore;

  constructor(deps: MembersDeps, sessions: SessionStore) {
    this.deps = deps;
    this.sessions = sessions;
  }

  /** The checks, then the lookup: a preview to confirm, or the offer to enter the details by hand. */
  async start(actor: Actor, input: AddInput, now = new Date()): Promise<AddPreview> {
    if (!canUsePanel(actor)) throw new UserFacingError(coreStrings.noPermission);
    const sessionOwner = previewOwner(actor);
    const fid = parseFid(input.fid);
    const alliance = await this.allianceFor(actor, input.allianceTag);
    await this.check(actor, input.userId, alliance, input.rank, fid);
    const base = {
      userId: input.userId,
      allianceId: alliance.id,
      allianceTag: alliance.tag,
      rank: input.rank,
      fid,
    };
    const result = await this.deps.provider.lookup(fid);
    if (result.status === 'found') {
      const p = result.player;
      const account: AccountData = {
        fid,
        nickname: p.nickname,
        furnaceLevel: p.furnaceLevel,
        kid: p.kid,
        ingameAllianceTag: p.allianceTag,
        ingameRank: p.allianceRank,
        dataSource: 'whiteoutstats',
      };
      const state: AddState = { ...base, account };
      const sessionId = await this.sessions.create(sessionOwner, ADD_SESSION_KIND, state, now);
      return {
        kind: 'found',
        sessionId,
        userId: input.userId,
        allianceTag: alliance.tag,
        rank: input.rank,
        player: p,
      };
    }
    if (result.status === 'unavailable') {
      this.deps.logger.warn({ reason: result.reason }, 'player lookup unavailable');
    }
    const state: AddState = { ...base, account: null };
    const sessionId = await this.sessions.create(sessionOwner, ADD_SESSION_KIND, state, now);
    return { kind: 'missing', sessionId, fid, reason: result.status };
  }

  /** Before Enter details opens the form: the session must still be there. */
  async checkSession(sessionId: string, owner: string, now = new Date()): Promise<void> {
    await this.load(sessionId, owner, now);
  }

  /** The form of Enter details: the same preview, with the details typed by the staff. */
  async enterDetails(
    sessionId: string,
    owner: string,
    input: { nickname: string; furnace: string },
    now = new Date(),
  ): Promise<AddPreview> {
    const state = await this.load(sessionId, owner, now);
    const account: AccountData = {
      fid: state.fid,
      nickname: parseNickname(input.nickname),
      furnaceLevel: parseFurnace(input.furnace),
      kid: null,
      ingameAllianceTag: null,
      ingameRank: null,
      dataSource: 'manual',
    };
    await this.sessions.save(sessionId, { ...state, account }, now);
    return {
      kind: 'manual',
      sessionId,
      userId: state.userId,
      allianceTag: state.allianceTag,
      rank: state.rank,
      fid: state.fid,
      nickname: account.nickname,
      furnaceLevel: account.furnaceLevel,
    };
  }

  /** Confirm: the checks again, then the registration and the welcome. Closes the session. */
  async confirm(sessionId: string, actor: Actor, now = new Date()): Promise<AddResult> {
    // The claim is atomic: a second Confirm, or a Cancel, on the same session finds nothing and stops here.
    const parsed = stateSchema.safeParse(
      await this.sessions.claim(sessionId, previewOwner(actor), ADD_SESSION_KIND, now),
    );
    if (!parsed.success || !parsed.data.account) throw new UserFacingError(s.addExpired);
    const state = parsed.data;
    const account = parsed.data.account;
    let done: { alliance: Alliance; info: MemberInfo | null; member: MemberRow };
    try {
      done = await this.register(actor, state, account, now);
    } catch (error) {
      // Nothing was written: Confirm and Cancel keep working on the preview.
      await this.sessions.save(sessionId, state, now);
      throw error;
    }
    const { alliance, info, member } = done;
    const { notes } = await welcomeApproved(this.deps, {
      info,
      member,
      alliance,
      // Nobody to message without Discord: welcomeApproved sends no private message then.
      dm: state.userId === null ? '' : addedDm(alliance.tag, state.rank, account, this.deps.giftcodes),
    });
    const { logger } = this.deps;
    await bestEffort(logger, 'audit', () =>
      this.deps.audit.record({
        actorId: actor.identityId,
        action: 'member.added',
        target: mention(personOfMember(member)),
        details: { alliance: alliance.tag, rank: state.rank, fid: account.fid, source: account.dataSource },
        allianceId: alliance.id,
      }),
    );
    await bestEffort(logger, 'session cleanup', () => this.sessions.remove(sessionId));
    return {
      userId: state.userId,
      identityId: member.identityId,
      allianceTag: alliance.tag,
      rank: state.rank,
      notes,
    };
  }

  /** Cancel: closes the session without writing anything. */
  async cancel(sessionId: string, owner: string, now = new Date()): Promise<void> {
    // The claim is atomic: a Confirm at the same moment finds nothing.
    if ((await this.sessions.claim(sessionId, owner, ADD_SESSION_KIND, now)) === null) {
      throw new UserFacingError(s.addExpired);
    }
    await this.sessions.remove(sessionId);
  }

  private async register(
    actor: Actor,
    state: AddState,
    account: AccountData,
    now: Date,
  ): Promise<{ alliance: Alliance; info: MemberInfo | null; member: MemberRow }> {
    const alliance = await this.deps.alliances.findById(state.allianceId);
    if (!alliance) throw new Error(`alliance ${state.allianceId} not found`);
    const checked = await this.check(actor, state.userId, alliance, state.rank, account.fid);
    const { info } = checked;
    if (state.userId === null) {
      // A new identity without Discord; it goes away again when the registration does not happen.
      const identityId = await this.deps.identities.createPortal();
      let member: MemberRow | null = null;
      try {
        member = await this.deps.repo.addApproved(
          identityId,
          alliance.id,
          account,
          state.rank,
          actor.identityId,
          now,
        );
      } finally {
        // Best effort: a failed cleanup must not hide why the registration did not happen (the Player ID taken).
        if (!member) {
          await bestEffort(this.deps.logger, 'unused identity cleanup', () =>
            this.deps.identities.deleteIfUnused(identityId),
          );
        }
      }
      if (!member) throw new UserFacingError(s.addFidTaken(account.fid));
      return { alliance, info, member };
    }
    const identityId = checked.identityId;
    if (identityId === null) throw new Error('missing identity');
    const member = await this.deps.repo.addApproved(
      identityId,
      alliance.id,
      account,
      state.rank,
      actor.identityId,
      now,
    );
    if (member) return { alliance, info, member };
    // A request with its card, or an approval, arrived after the checks: the transaction wrote nothing.
    await this.refuseRegistered(state.userId, await this.deps.repo.get(identityId));
    throw new UserFacingError(s.addAlreadyMember(`<@${state.userId}>`));
  }

  /** The alliance option, or the author's alliance. */
  private async allianceFor(actor: Actor, tag: string | null): Promise<Alliance> {
    if (tag === null) {
      if (actor.allianceId === null) throw new UserFacingError(s.addPickAlliance);
      const own = await this.deps.alliances.findById(actor.allianceId);
      if (!own) throw new Error(`alliance ${actor.allianceId} not found`);
      return own;
    }
    const wanted = tag.trim().toUpperCase();
    const alliance = await this.deps.alliances.findByTag(wanted);
    if (!alliance) throw new UserFacingError(structureStrings.allianceNotFound(wanted));
    return alliance;
  }

  /**
   * The checks of /member add, at the start and again on Confirm. Returns the user as the server has them, and
   * their identity (made the first time the bot meets them). Both are null for a player without Discord.
   */
  private async check(
    actor: Actor,
    userId: string | null,
    alliance: Alliance,
    rank: Rank,
    fid: string,
  ): Promise<{ info: MemberInfo | null; identityId: IdentityId | null }> {
    if (alliance.status !== 'active') {
      throw new UserFacingError(structureStrings.allianceNotFound(alliance.tag));
    }
    // The rules of Approve: nobody registers themselves, except the Admins.
    if (
      !isStaffOf(actor, alliance.id) ||
      !canAssignRank(actor, alliance.id, rank) ||
      (userId !== null && !actor.isAdmin && actor.discordUserId === userId)
    ) {
      throw new UserFacingError(coreStrings.noPermission);
    }
    let info: MemberInfo | null = null;
    let identityId: IdentityId | null = null;
    if (userId === null) {
      // No Discord: the portal must be on and open; the identity is made on Confirm.
      const { portal } = this.deps;
      if (portal === null) throw new UserFacingError(s.addNoPortal);
      if (!portal.open) throw new UserFacingError(portalStrings.closed, { key: ERROR_KEYS.portalClosed });
    } else {
      info = await this.deps.gateway().getMember(userId);
      if (!info) throw new UserFacingError(s.userNotInServer);
      if (info.bot) throw new UserFacingError(s.addBot);
      identityId = await this.deps.identities.forDiscord(userId);
      await this.refuseRegistered(userId, await this.deps.repo.get(identityId));
    }
    const owner = await this.deps.repo.fidOwner(fid);
    if (
      owner &&
      (identityId === null || owner.identityId !== identityId) &&
      (owner.status === 'pending' || owner.status === 'approved')
    ) {
      throw new UserFacingError(s.addFidTaken(fid));
    }
    return { info, identityId };
  }

  /**
   * Approved, or waiting with its card in #{tag}-staff: not from here, the card is the one path. A request without a
   * card, a rejection (even within 24 hours) or a member who left can be registered.
   */
  private async refuseRegistered(userId: string, member: MemberRow | null): Promise<void> {
    if (member?.status === 'approved') throw new UserFacingError(s.addAlreadyMember(`<@${userId}>`));
    if (member?.status === 'pending' && member.reviewMessageId !== null) {
      const tag = (await this.deps.alliances.findById(member.allianceId))?.tag ?? '?';
      throw new UserFacingError(s.addAlreadyPending(`<@${userId}>`, tag));
    }
  }

  private async load(sessionId: string, owner: string, now: Date): Promise<AddState> {
    const parsed = stateSchema.safeParse(await this.sessions.get(sessionId, owner, ADD_SESSION_KIND, now));
    if (!parsed.success) throw new UserFacingError(s.addExpired);
    return parsed.data;
  }
}
