import type {
  AttendanceDot,
  DiplomatRow,
  MemberAlert,
  MemberPill,
  MemberRow,
  MemberStatusFilter,
  Rank,
} from '@api/admin';
import type { Verdict } from '@api/core';
import { ATTENDANCE_LABEL } from '@admin/domain';
import { MEMBER_STATUS_LABEL } from '@admin/domain/labels';
import { fmtDateShort } from '@shared/lib/format';

// The words of the members pages: the rules stay on the server,
// these only show its answers.

export const RANKS: readonly Rank[] = ['R1', 'R2', 'R3', 'R4', 'R5'];
/** A rank in game is free text from Whiteout Stats: a chip only for R1–R5. */
export const isRank = (v: string): v is Rank => (RANKS as readonly string[]).includes(v);

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const PILLS: { key: MemberPill; label: string }[] = [
  { key: 'all', label: 'All' },
  ...RANKS.map((r) => ({ key: r as MemberPill, label: r })),
  { key: 'attention', label: 'Needs attention' },
  { key: 'giftoff', label: 'Gift codes off' },
  { key: 'farms', label: 'Farm accounts' },
  { key: 'manual', label: 'Entered by hand' },
  { key: 'returning', label: 'Returning' },
];
export const parsePill = (v: string | null): MemberPill => PILLS.find((p) => p.key === v)?.key ?? 'all';

export const STATUS_OPTIONS: { value: MemberStatusFilter; label: string }[] = [
  { value: 'approved', label: 'Members' },
  { value: 'pending', label: 'Waiting for review' },
  { value: 'left', label: 'Not a member' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'any', label: 'Any status' },
];
export const parseStatus = (v: string | null): MemberStatusFilter =>
  STATUS_OPTIONS.find((o) => o.value === v)?.value ?? 'approved';

/** "Main + 2 farms", "Main only", "No account". */
export function accountsLabel(r: Pick<MemberRow, 'main' | 'farms'>): string {
  if (!r.main && r.farms.length === 0) return 'No account';
  const farms = r.farms.length === 0 ? '' : ` + ${plural(r.farms.length, 'farm')}`;
  return r.main ? `Main${farms || ' only'}` : plural(r.farms.length, 'farm');
}

export function alertText(a: MemberAlert): string {
  switch (a.kind) {
    case 'mismatch':
      return a.detail ? `Other alliance in game (${a.detail})` : 'Other alliance in game';
    case 'other_state':
      return a.detail ? `Other state in game (${a.detail})` : 'Other state in game';
    case 'left':
      return 'Left the server';
    case 'waiting':
      return a.detail ? `Waiting ${a.detail}` : 'Waiting';
    case 'manual':
      return 'Entered by hand';
    case 'returning':
      return 'Former member';
    case 'giftcodes_off':
      return a.detail ? `Gift codes off · ${a.detail}` : 'Gift codes off';
  }
}

/** The dots of the API with the tooltip: "Bear Trap 1 · 22 Nov · Going". */
export const dotItems = (dots: readonly AttendanceDot[]) =>
  dots.map((d) => ({
    state: d.state,
    label: `${d.eventName} · ${fmtDateShort(d.startsAt)} · ${ATTENDANCE_LABEL[d.state]}`,
  }));

const OK: Verdict = { ok: true };

/**
 * The ranks of the Change rank menu and dialog, each with its verdict: the current one, the ones the server lists in
 * `rankOptions`, the others refused with the reason. Nothing is decided here.
 */
export function rankChoices(row: MemberRow): { rank: Rank; verdict: Verdict }[] {
  return RANKS.map((rank) => ({
    rank,
    verdict:
      rank === row.member.rank
        ? { ok: false, reason: `The member is already ${rank}.` }
        : row.actions.rankOptions.includes(rank)
          ? OK
          : { ok: false, reason: 'You can only give ranks below your own.' },
  }));
}

/** Under a rank select: why some ranks are missing (the server gave the list); undefined when every rank is there. */
export function rankLimitHint(ranks: readonly Rank[]): string | undefined {
  const missing = RANKS.filter((r) => !ranks.includes(r)).reverse();
  if (missing.length === 0) return undefined;
  return `${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not in the list: you can only give ranks below your own.`;
}

/** Where a diplomat is when not shown by the tag of an alliance: the status of the registration, or none. */
export function diplomatStatus(row: DiplomatRow): string | null {
  if (row.alliance) return null;
  return row.memberStatus === null ? 'Not a member' : MEMBER_STATUS_LABEL[row.memberStatus];
}

/**
 * Needs attention on the members page: every status, so it lists the same people the Overview counts (one rule on the
 * server, `needsAttention`): requests waiting and members who just left too.
 */
export const ATTENTION_LINK = '/members?filter=attention&status=any';
