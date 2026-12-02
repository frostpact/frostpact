import type { IdentityId } from '../../core/identity/types.ts';

export const GIFT_CODE_STATUSES = [
  'validating',
  'active',
  'completed',
  'invalid',
  'expired',
  'used_up',
] as const;
export type GiftCodeStatus = (typeof GIFT_CODE_STATUSES)[number];
/** A code the game closed for everyone: no more requests for it. */
export type ClosedStatus = 'invalid' | 'expired' | 'used_up';

export const REDEMPTION_STATUSES = ['pending', 'success', 'already_claimed', 'failed', 'skipped'] as const;
export type RedemptionStatus = (typeof REDEMPTION_STATUSES)[number];
export type FinalStatus = Exclude<RedemptionStatus, 'pending'>;

export type CodeSource = 'manual' | 'auto';

export interface GiftCodeRow {
  code: string;
  source: CodeSource;
  addedBy: IdentityId | null;
  status: GiftCodeStatus;
  firstSeenAt: Date;
  validatedAt: Date | null;
  progressMessageId: string | null;
  attempts: number;
  nextAttemptAt: Date | null;
}

export type RedemptionCounts = Record<RedemptionStatus, number>;

export interface QueueState {
  paused: boolean;
  pausedReason: string | null;
  pausedAt: Date | null;
  unknownStreak: number;
  sourceFailures: number;
}

/** A game account the queue redeems for. */
export interface TargetAccount {
  fid: string;
  identityId: IdentityId;
  /** Null for a person without Discord (a portal member): never sent a DM. */
  discordUserId: string | null;
  kind: 'main' | 'farm';
  nickname: string;
  /** The state used for the request: the account's, or its alliance's for a main account; null when unknown. */
  kid: number | null;
}

/** The next pending redemption that is due, with its account. */
export interface DueRedemption extends TargetAccount {
  code: string;
  attempts: number;
  /** Still an approved member with gift codes on: otherwise the row is dropped without a request. */
  eligible: boolean;
}

/** One code of the /profile field: how it went for the user's accounts. */
export interface ProfileCode {
  code: string;
  counts: RedemptionCounts;
}
