import { CODE_SOURCE_CREDIT } from '../../adapters/codesource.ts';
import { GIFT_CODE_MAX_LENGTH, GIFT_CODE_MIN_LENGTH } from '../../adapters/giftCodes.ts';
import { MAX_ATTEMPTS, PROFILE_CODES, SOURCE_DOWN_MIN, UNKNOWN_LIMIT } from './limits.ts';
import type { ClosedStatus, GiftCodeStatus } from './types.ts';

/** 1st, 2nd, 3rd, 4th… */
function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

export const giftcodesStrings = {
  // Panel in #gift-codes
  panelTitle: '🎁 Gift codes',
  panelBody: [
    "The bot redeems gift codes for your registered accounts (main and farms) through the official gift code page of Century Games. **It is on by default: press Turn off if you'd rather redeem codes yourself.**",
    'New codes come from the R4s and from whiteoutsurvival.dev. The bot tries each code on one account first, then redeems it for everyone with gift codes on, one request at a time.',
    `Press **Turn on** or **Turn off** for all your accounts, or use \`/account giftcodes\` for one of them. \`/profile\` shows your last ${PROFILE_CODES} codes.`,
  ].join('\n\n'),
  /** The panel in #gift-codes when nothing redeems the codes. */
  panelBodyNoRedeem: [
    'New gift codes are posted here as they come, from the R4s and from whiteoutsurvival.dev.',
    "Automatic redemption isn't configured on this installation: redeem the codes yourself in game.",
  ].join('\n\n'),
  credit: CODE_SOURCE_CREDIT,
  statusLabel: {
    validating: 'checking',
    active: 'being redeemed',
    completed: 'done',
    invalid: 'not valid',
    expired: 'expired',
    used_up: 'redemption limit reached',
  } satisfies Record<GiftCodeStatus, string>,

  // Replies
  invalidCode: `A gift code is ${GIFT_CODE_MIN_LENGTH}–${GIFT_CODE_MAX_LENGTH} letters and digits, e.g. VAX5g254j.`,
  staffOnly: 'Only R4s, R5s and Admins can add gift codes.',
  codeAdded: (code: string) =>
    `✅ Code **${code}** added. The bot tries it on one account first, then redeems it for everyone with gift codes on: follow it in #gift-codes.`,
  codeKnown: (code: string, status: string) => `Code **${code}** is already known (${status}).`,
  queuePaused: 'The queue is paused: codes are redeemed when an Admin resumes it.',
  turnedOn: (count: number, days: number) =>
    `✅ Gift codes on for ${count} account(s). Codes from the last ${days} days that still work will be redeemed for them in the next minutes; new codes as they come.`,
  paused: '⏸️ The gift code queue is paused. Resume it with `/giftcode resume`.',
  alreadyPaused: (reason: string | null) =>
    `The gift code queue is already paused${reason ? `: ${reason}` : ''}.`,
  resumed: '▶️ The gift code queue is running again.',
  notPaused: 'The gift code queue is not paused.',

  // Without automatic redemption
  posted: (code: string) => `🎁 New gift code: **${code}**. Redeem it yourself in game.`,
  codePosted: (code: string) => `✅ Code **${code}** added and posted in #gift-codes.`,
  statusPosted: 'posted',

  // #gift-codes
  progressHeader: (code: string, status: GiftCodeStatus, total: number) => {
    switch (status) {
      case 'completed':
        return total === 0
          ? `🎁 **${code}** works, but nobody has gift codes on yet: press **Turn on** above to get it.`
          : `🎁 **${code}**: done for ${total} account(s).`;
      case 'expired':
        return `⌛ **${code}** has expired: the bot stopped.`;
      case 'used_up':
        return `🚫 **${code}** reached its redemption limit: the bot stopped.`;
      case 'invalid':
        return `❌ **${code}** is not valid any more: the bot stopped.`;
      default:
        return `🎁 **${code}**: redeeming for ${total} account(s)…`;
    }
  },
  countsLine: (redeemed: number, claimed: number, failed: number, skipped: number) =>
    `✅ ${redeemed} redeemed · ⏭️ ${claimed} already claimed · ❌ ${failed} failed · ➖ ${skipped} skipped`,
  rejected: (code: string, status: ClosedStatus) => {
    switch (status) {
      case 'invalid':
        return `❌ **${code}** is not a valid gift code.`;
      case 'expired':
        return `⌛ **${code}** has expired.`;
      case 'used_up':
        return `🚫 **${code}** has reached its redemption limit.`;
    }
  },

  // Pauses (audit details, #bot-log)
  pauseBlocked: (detail: string) => `the gift code page refused the bot or asked for a check (${detail})`,
  pauseUnknown: (detail: string) => `${UNKNOWN_LIMIT} unknown answers in a row (last: ${detail})`,
  pauseCanaryState: (fid: string, kid: number) => `the canary account ${fid} is not in state ${kid}`,
  pauseCanaryNoState: (fid: string) =>
    `the state of the canary account ${fid} is unknown: register it, or create the main alliance`,
  pauseCanaryFailed: (code: string, error: string) =>
    `could not check code ${code} after ${MAX_ATTEMPTS} attempts (${error})`,
  pauseUnavailable: (detail: string) =>
    `the gift code service was unavailable at the ${ordinal(MAX_ATTEMPTS)} attempt for an account (${detail}); resume with /giftcode resume when it is back`,
  sourceDown: (reason: string) =>
    `⚠️ The gift code list of whiteoutsurvival.dev has not answered for ${SOURCE_DOWN_MIN} minutes (${reason}). R4s can still add codes with /giftcode add.`,

  // DMs to the owner of an account
  dmWrongState: (code: string, nickname: string, fid: string, kid: number) =>
    `⚠️ Gift code **${code}** could not be redeemed for your account **${nickname}** (${fid}): the game says it is not in state ${kid}. If the account moved to another state, remove it and add it again (\`/account remove\`, \`/account add-farm\`); for your main account, open a Member support ticket.`,
  dmNoState: (code: string, nickname: string, fid: string) =>
    `⚠️ Gift code **${code}** was skipped for your account **${nickname}** (${fid}): its state is unknown. Remove it and add it again with the state (\`/account remove\`, \`/account add-farm\`).`,

  // /profile
  profileTitle: `Gift codes (last ${PROFILE_CODES})`,
  profileNone: 'No gift codes yet.',
  profileOff: 'Automatic gift codes are off: turn them on in #gift-codes or with `/account giftcodes`.',
} as const;
