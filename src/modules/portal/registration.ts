import type { Logger } from '../../core/logger.ts';
import type { IdentityRepo } from '../../core/identity/identityRepo.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import { ApiError } from '../../core/web/errors.ts';
import type { Id } from '../../core/web/apiTypes.ts';
import type { MemberRepo } from '../members/memberRepo.ts';
import type { RegistrationService } from '../members/registrationService.ts';
import type { AllianceRepo } from '../structure/allianceRepo.ts';
import type { PortalChoice, RegisterPreview } from './api/types.ts';
import { portalStrings } from './strings.ts';

const KIND_ORDER = { main: 0, sister: 1, academy: 2 } as const;

/** The registration from the portal: the services of the Discord registration, without Discord. */
export class PortalRegistration {
  private readonly registration: RegistrationService;
  private readonly identities: IdentityRepo;
  private readonly allianceRepo: AllianceRepo;
  private readonly members: MemberRepo;
  private readonly logger: Logger;
  private readonly open: boolean;

  constructor(deps: {
    registration: RegistrationService;
    identities: IdentityRepo;
    alliances: AllianceRepo;
    members: MemberRepo;
    logger: Logger;
    open: boolean;
  }) {
    this.registration = deps.registration;
    this.identities = deps.identities;
    this.allianceRepo = deps.alliances;
    this.members = deps.members;
    this.logger = deps.logger;
    this.open = deps.open;
  }

  /** The registration is closed with the portal. */
  checkOpen(): void {
    if (!this.open) throw new ApiError(403, 'portal_closed', portalStrings.closed);
  }

  /** The alliances that take requests, the main one first. */
  async alliances(): Promise<{ id: Id; tag: string; name: string }[]> {
    this.checkOpen();
    const active = await this.allianceRepo.listActive();
    return active
      .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.tag.localeCompare(b.tag))
      .map((a) => ({ id: String(a.id), tag: a.tag, name: a.name }));
  }

  /** The checks and the lookup; `identityId` when a session exists. */
  async lookup(
    identityId: IdentityId | null,
    allianceId: number,
    fid: string,
    now = new Date(),
  ): Promise<RegisterPreview> {
    this.checkOpen();
    const result = await this.registration.portalLookup(identityId, allianceId, fid, now);
    if (result.kind === 'manual') return { kind: 'manual', reason: result.reason };
    const { player } = result;
    return {
      kind: 'found',
      player: {
        fid: result.fid,
        nickname: player.nickname,
        furnaceLevel: player.furnaceLevel,
        state: player.kid,
        allianceTag: player.allianceTag,
        allianceRank: player.allianceRank,
      },
    };
  }

  /**
   * The request. Without a session a new identity is created, and deleted again when the request fails, so a
   * refused registration leaves nothing behind.
   */
  async register(
    identityId: IdentityId | null,
    allianceId: number,
    fid: string,
    choice: PortalChoice,
    now = new Date(),
  ): Promise<{ identityId: IdentityId; allianceTag: string; created: boolean }> {
    this.checkOpen();
    const created = identityId === null;
    const id = identityId ?? (await this.identities.createPortal());
    try {
      const { allianceTag } = await this.registration.portalSubmit(id, allianceId, fid, choice, now);
      return { identityId: id, allianceTag, created };
    } catch (err) {
      if (created) await this.cleanUp(id);
      throw err;
    }
  }

  /**
   * A request that failed after the member row was written (the card, the reminder) leaves nothing behind: the
   * member goes (its accounts with it), then the identity. Best effort: the original error is the one to show.
   */
  private async cleanUp(id: IdentityId): Promise<void> {
    try {
      await this.members.deleteMember(id);
      await this.identities.deleteIfUnused(id);
    } catch (err) {
      this.logger.error({ err, identityId: id }, 'could not clean up a failed portal registration');
    }
  }
}
