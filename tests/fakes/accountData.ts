import type { AccountData } from '../../src/modules/members/types.ts';

/** Account data as a successful Whiteout Stats lookup gives it (state 1234, alliance ELM). */
export function lookedUp(fid: string, over: Partial<AccountData> = {}): AccountData {
  return {
    fid,
    nickname: `Chief${fid.slice(-3)}`,
    furnaceLevel: 80,
    kid: 1234,
    ingameAllianceTag: 'ELM',
    ingameRank: 'R3',
    dataSource: 'whiteoutstats',
    ...over,
  };
}
