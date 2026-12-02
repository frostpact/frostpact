import type { GiftCodeStatus, MemberStatus, Occurrence, RedemptionStatus } from '@api/admin';

/** The words of the bot for each status (the *_LABEL maps). */
export const MEMBER_STATUS_LABEL: Record<MemberStatus, string> = {
  pending: 'Waiting for review',
  approved: 'Member',
  rejected: 'Rejected',
  left: 'Not a member',
};
export const OCCURRENCE_STATUS_LABEL: Record<Occurrence['status'], string> = {
  scheduled: 'Scheduled',
  posted: 'Posted',
  done: 'Ended',
  skipped: 'Cancelled',
  projected: 'Upcoming',
};
export const GIFTCODE_STATUS_LABEL: Record<GiftCodeStatus, string> = {
  validating: 'Checking',
  active: 'Being redeemed',
  completed: 'Done',
  invalid: 'Not valid',
  expired: 'Expired',
  used_up: 'Redemption limit reached',
};
/** Without automatic redemption a code is only posted in #gift-codes. */
export const GIFTCODE_POSTED_LABEL = 'Posted';
/** What the gift code pages say on an installation without GIFTCODE_SIGN_KEY. */
export const GIFTCODE_REDEEM_OFF =
  "Automatic redemption isn't configured on this installation: the bot posts each new code in #gift-codes, and members redeem it in game.";
/** The status of a code as the gift code pages write it: "Posted" when nothing redeems the codes. */
export function giftCodeStatusText(status: GiftCodeStatus, redeem: boolean): string {
  return redeem ? GIFTCODE_STATUS_LABEL[status] : GIFTCODE_POSTED_LABEL;
}
export const REDEMPTION_STATUS_LABEL: Record<RedemptionStatus, string> = {
  pending: 'Pending',
  success: 'Redeemed',
  already_claimed: 'Already claimed',
  failed: 'Failed',
  skipped: 'Skipped',
};
