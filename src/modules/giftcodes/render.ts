import type { MessagePayloadLike } from '../../core/gateway/types.ts';
import type { ProfileField } from '../../core/profileSections.ts';
import { plain } from '../../core/text.ts';
import { giftcodesStrings as s } from './strings.ts';
import type { ClosedStatus, GiftCodeRow, ProfileCode, RedemptionCounts, RedemptionStatus } from './types.ts';

const SYMBOLS: Record<RedemptionStatus, string> = {
  success: '✅',
  already_claimed: '⏭️',
  failed: '❌',
  skipped: '➖',
  pending: '⏳',
};

export function totalOf(counts: RedemptionCounts): number {
  return Object.values(counts).reduce((sum, n) => sum + n, 0);
}

function withCredit(lines: string[], code: Pick<GiftCodeRow, 'source'>): MessagePayloadLike {
  // whiteoutsurvival.dev asks to be credited where its codes are shown.
  if (code.source === 'auto') lines.push(`-# ${s.credit}`);
  return { content: lines.join('\n'), allowedMentions: { parse: [] } };
}

/** The one message per code in #gift-codes, edited every 25 accounts and at the end. */
export function progressMessage(
  code: Pick<GiftCodeRow, 'code' | 'status' | 'source'>,
  counts: RedemptionCounts,
): MessagePayloadLike {
  return withCredit(
    [
      s.progressHeader(code.code, code.status, totalOf(counts)),
      s.countsLine(counts.success, counts.already_claimed, counts.failed, counts.skipped),
    ],
    code,
  );
}

/** A new code the canary showed to be invalid, expired or used up. */
export function rejectedMessage(
  code: Pick<GiftCodeRow, 'code' | 'source'>,
  status: ClosedStatus,
): MessagePayloadLike {
  return withCredit([s.rejected(code.code, status)], code);
}

/** A new code in #gift-codes when nothing redeems it, with the credit of the source. */
export function postedMessage(code: Pick<GiftCodeRow, 'code' | 'source'>): MessagePayloadLike {
  return withCredit([s.posted(code.code)], code);
}

export function wrongStateDm(code: string, nickname: string, fid: string, kid: number): MessagePayloadLike {
  return { content: s.dmWrongState(code, plain(nickname), fid, kid), allowedMentions: { parse: [] } };
}

export function noStateDm(code: string, nickname: string, fid: string): MessagePayloadLike {
  return { content: s.dmNoState(code, plain(nickname), fid), allowedMentions: { parse: [] } };
}

/** The /profile field: the last codes with how they went for the user's accounts. */
export function profileField(codes: readonly ProfileCode[], anyOn: boolean): ProfileField {
  const lines = codes.map((c) => {
    const parts = (Object.keys(SYMBOLS) as RedemptionStatus[])
      .filter((status) => c.counts[status] > 0)
      .map((status) => `${SYMBOLS[status]} ${c.counts[status]}`);
    return `**${c.code}** · ${parts.join(' · ')}`;
  });
  if (lines.length === 0) lines.push(s.profileNone);
  if (!anyOn) lines.push(s.profileOff);
  return { name: s.profileTitle, value: lines.join('\n') };
}
