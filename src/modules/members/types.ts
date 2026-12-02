import type { IdentityId } from '../../core/identity/types.ts';
import type { Rank } from '../../core/permissions.ts';
import type { ProfileField } from '../../core/profileSections.ts';

export type MemberStatus = 'pending' | 'approved' | 'rejected' | 'left';
export type AccountKind = 'main' | 'farm';
export type DataSource = 'whiteoutstats' | 'manual';

export interface MemberRow {
  identityId: IdentityId;
  /** The snowflake; null for a person without Discord (a portal member). */
  discordUserId: string | null;
  allianceId: number;
  rank: Rank;
  status: MemberStatus;
  reviewMessageId: string | null;
  requestedAt: Date;
  approvedBy: IdentityId | null;
  approvedAt: Date | null;
  rejectedReason: string | null;
  rejectedAt: Date | null;
  previouslyApproved: boolean;
}

/** What a lookup or the manual form tells us about a game account. */
export interface AccountData {
  fid: string;
  nickname: string;
  furnaceLevel: number | null;
  kid: number | null;
  ingameAllianceTag: string | null;
  ingameRank: string | null;
  dataSource: DataSource;
}

export interface PlayerAccount extends AccountData {
  identityId: IdentityId;
  kind: AccountKind;
  allianceMismatchDays: number;
  lastSyncedAt: Date | null;
  giftcodesEnabled: boolean;
}

export interface ProfileData {
  identityId: IdentityId;
  member: MemberRow;
  allianceTag: string | null;
  accounts: PlayerAccount[];
  /** Fields added by the other modules (ProfileSections). */
  sections: ProfileField[];
}
