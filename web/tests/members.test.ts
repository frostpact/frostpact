import { describe, expect, it } from 'vitest';
import type { DiplomatRow, MemberRow } from '@api/admin';
import { membersPath } from '@admin/api/queries';
import { accountsLabel, diplomatStatus, rankChoices, rankLimitHint } from '@admin/lib/members';

const row = (rank: MemberRow['member']['rank'], rankOptions: MemberRow['actions']['rankOptions']) =>
  ({ member: { rank }, actions: { rankOptions } }) as MemberRow;

describe('the members pages', () => {
  it('show every rank with the verdict the server gave', () => {
    expect(rankChoices(row('R2', ['R1', 'R3']))).toEqual([
      { rank: 'R1', verdict: { ok: true } },
      { rank: 'R2', verdict: { ok: false, reason: 'The member is already R2.' } },
      { rank: 'R3', verdict: { ok: true } },
      { rank: 'R4', verdict: { ok: false, reason: 'You can only give ranks below your own.' } },
      { rank: 'R5', verdict: { ok: false, reason: 'You can only give ranks below your own.' } },
    ]);
  });

  it('say why ranks are missing from a select, highest first', () => {
    expect(rankLimitHint(['R1', 'R2', 'R3'])).toBe(
      'R5 and R4 are not in the list: you can only give ranks below your own.',
    );
    expect(rankLimitHint(['R1', 'R2', 'R3', 'R4'])).toBe(
      'R5 is not in the list: you can only give ranks below your own.',
    );
    expect(rankLimitHint(['R1', 'R2', 'R3', 'R4', 'R5'])).toBeUndefined();
  });

  it('count the accounts', () => {
    const account = { fid: '1' } as MemberRow['main'];
    expect(accountsLabel({ main: account, farms: [] })).toBe('Main only');
    expect(accountsLabel({ main: account, farms: [account, account] as MemberRow['farms'] })).toBe(
      'Main + 2 farms',
    );
    expect(accountsLabel({ main: null, farms: [] })).toBe('No account');
  });

  it('send only the parameters of the list that are set', () => {
    expect(membersPath({})).toBe('/api/admin/members');
    expect(
      membersPath({ status: 'any', q: 'ana bo', filter: 'all', sort: 'member', dir: 'asc', alliance: '2' }),
    ).toBe('/api/admin/members?alliance=2&status=any&q=ana+bo&filter=all&sort=member&dir=asc');
    expect(membersPath({ q: '' })).toBe('/api/admin/members');
  });

  it('say where each diplomat is: the alliance of a member, else the status, Not a member without one', () => {
    const diplomat = (memberStatus: DiplomatRow['memberStatus'], alliance: DiplomatRow['alliance'] = null) =>
      ({ id: '1', discordName: 'Zed', username: 'zed', memberStatus, alliance }) as DiplomatRow;
    expect(diplomatStatus(diplomat('approved', { id: '2', tag: 'OAK' }))).toBeNull();
    expect(diplomatStatus(diplomat(null))).toBe('Not a member');
    expect(diplomatStatus(diplomat('left'))).toBe('Not a member');
    expect(diplomatStatus(diplomat('pending'))).toBe('Waiting for review');
    expect(diplomatStatus(diplomat('rejected'))).toBe('Rejected');
  });
});
