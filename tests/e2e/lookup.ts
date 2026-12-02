import type { LookupResult, PlayerDataProvider } from '../../src/adapters/playerData.ts';

const FIRST = ['Frost', 'Snow', 'Ice', 'Polar', 'Aurora', 'Glacier', 'Winter', 'Blizzard', 'Rime', 'Husky'];
const SECOND = ['Wolf', 'Fang', 'Warden', 'Rider', 'Spark', 'Hunter', 'Breaker', 'Falcon', 'Fox', 'Shard'];

/** A Player ID that no member of the seed holds, found with a fixed name (the portal registration story). */
export const KIRA_FID = '411111160';

/**
 * The player lookup of the end-to-end server: a Player ID that
 * starts with 4 is found (in game in ELM, state 1234, a name made from the id), any other one is not.
 */
export class E2eLookup implements PlayerDataProvider {
  async lookup(fid: string): Promise<LookupResult> {
    const quota = { remainingMinute: 50, remainingDay: 4000 };
    if (!fid.startsWith('4')) return { status: 'not_found', quota };
    // The player of the portal registration story: Kira, FC5, in the state of the alliance.
    if (fid === KIRA_FID) {
      return {
        status: 'found',
        player: {
          fid,
          nickname: 'Kira',
          furnaceLevel: 55,
          kid: 5678,
          allianceTag: 'ELM',
          allianceRank: 'R2',
        },
        quota,
      };
    }
    let h = 7;
    for (const ch of fid) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return {
      status: 'found',
      player: {
        fid,
        nickname: `${FIRST[h % FIRST.length]}${SECOND[(h >>> 5) % SECOND.length]}`,
        furnaceLevel: 28 + ((h >>> 9) % 22),
        kid: 1234,
        allianceTag: 'ELM',
        allianceRank: 'R2',
      },
      quota,
    };
  }
}
