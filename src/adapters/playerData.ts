/** Game data of one account, as an external source knows it. */
export interface PlayerData {
  fid: string;
  nickname: string;
  /** Raw furnace level: 1–30, then FC levels (35 = FC1). */
  furnaceLevel: number | null;
  /** State number. */
  kid: number | null;
  allianceTag: string | null;
  allianceRank: string | null;
}

export interface Quota {
  remainingMinute: number | null;
  remainingDay: number | null;
}

export type LookupResult =
  | { status: 'found'; player: PlayerData; quota: Quota }
  | { status: 'not_found'; quota: Quota }
  | { status: 'unavailable'; reason: string; quota: Quota };

export interface PlayerDataProvider {
  /** Never throws: any failure is `unavailable`. */
  lookup(fid: string): Promise<LookupResult>;
}

/**
 * Whiteout Stats answers 429 both when the requests of this minute and when those of the day are spent. With no
 * requests left this minute and the day not spent (or not known), it is the minute limit: worth trying again in a
 * moment, not tomorrow.
 */
export function minuteLimitReached(result: LookupResult): boolean {
  return (
    result.status === 'unavailable' &&
    result.reason === 'HTTP 429' &&
    result.quota.remainingMinute === 0 &&
    result.quota.remainingDay !== 0
  );
}
