import { describe, expect, it } from 'vitest';
import type { playerAccounts } from '../../../src/core/db/schema.ts';
import { memberAlerts, needsAttention, type AlertInput } from '../../../src/modules/admin/read/alerts.ts';
import type { MemberRow } from '../../../src/modules/members/types.ts';
import { testIdentity } from '../../helpers/people.ts';

const NOW = new Date('2026-11-24T15:00:00Z');
const HOUR = 3_600_000;
const member = (over: Partial<MemberRow> = {}): MemberRow => ({
  identityId: testIdentity('u1'),
  discordUserId: 'u1',
  allianceId: 1,
  rank: 'R2',
  status: 'approved',
  reviewMessageId: null,
  requestedAt: new Date(NOW.getTime() - 100 * HOUR),
  approvedBy: testIdentity('staff'),
  approvedAt: new Date(NOW.getTime() - 90 * HOUR),
  rejectedReason: null,
  rejectedAt: null,
  previouslyApproved: false,
  ...over,
});
const account = (
  over: Partial<typeof playerAccounts.$inferSelect> = {},
): typeof playerAccounts.$inferSelect => ({
  fid: '411111111',
  identityId: testIdentity('u1'),
  kind: 'main',
  nickname: 'Ana',
  furnaceLevel: 30,
  kid: 1234,
  dataSource: 'whiteoutstats',
  ingameAllianceTag: 'ELM',
  ingameRank: 'R2',
  allianceMismatchDays: 0,
  lastSyncedAt: NOW,
  giftcodesEnabled: true,
  ...over,
});
const input = (over: Partial<AlertInput> = {}): AlertInput => ({
  member: member(),
  accounts: [account()],
  alliance: { kid: 1234 },
  leftAt: undefined,
  giftcodes: true,
  now: NOW,
  ...over,
});

describe('memberAlerts and needsAttention (one rule for the Overview and the members pages)', () => {
  it('gives every alert of a member, most urgent first', () => {
    const alerts = memberAlerts(
      input({
        member: member({
          status: 'pending',
          requestedAt: new Date(NOW.getTime() - 52 * HOUR),
          previouslyApproved: true,
        }),
        accounts: [
          account({ allianceMismatchDays: 3, ingameAllianceTag: null, kid: 999 }),
          account({ fid: '411111112', kind: 'farm', dataSource: 'manual', giftcodesEnabled: false }),
        ],
      }),
    );
    expect(alerts).toEqual([
      { kind: 'waiting', detail: '52 h' },
      { kind: 'mismatch', detail: 'none' },
      { kind: 'other_state', detail: '999' },
      { kind: 'manual' },
      { kind: 'returning' },
    ]);
    expect(needsAttention(alerts)).toBe(true);
  });

  it('counts a request with or without its card, a mismatch of the main account only, a departure of 14 days', () => {
    const waiting = (hours: number, card: string | null) =>
      memberAlerts(
        input({
          member: member({
            status: 'pending',
            reviewMessageId: card,
            requestedAt: new Date(NOW.getTime() - hours * HOUR),
          }),
        }),
      );
    expect(waiting(48, null)).toEqual([{ kind: 'waiting', detail: '48 h' }]);
    expect(waiting(48, 'card')).toEqual([{ kind: 'waiting', detail: '48 h' }]);
    expect(waiting(47, 'card')).toEqual([]);
    const farmOnly = memberAlerts(
      input({ accounts: [account(), account({ fid: '2', kind: 'farm', allianceMismatchDays: 9 })] }),
    );
    expect(needsAttention(farmOnly)).toBe(false);
    const leftAt = new Date(NOW.getTime() - 3 * 24 * HOUR);
    expect(memberAlerts(input({ member: member({ status: 'left' }), leftAt }))).toEqual([
      { kind: 'left', detail: leftAt.toISOString() },
    ]);
    expect(memberAlerts(input({ member: member({ status: 'left' }) }))).toEqual([]);
  });

  it('says gift codes off only with the module on, for an approved member, with how many accounts', () => {
    const accounts = [account(), account({ fid: '2', kind: 'farm', giftcodesEnabled: false })];
    expect(memberAlerts(input({ accounts }))).toEqual([{ kind: 'giftcodes_off', detail: '1 of 2 accounts' }]);
    expect(memberAlerts(input({ accounts, giftcodes: false }))).toEqual([]);
    expect(memberAlerts(input({ accounts: [account({ giftcodesEnabled: false })] }))).toEqual([
      { kind: 'giftcodes_off' },
    ]);
    expect(needsAttention(memberAlerts(input({ accounts })))).toBe(false);
  });
});
