import type { LookupResult, PlayerData, PlayerDataProvider } from '../../src/adapters/playerData.ts';

export class FakePlayerData implements PlayerDataProvider {
  readonly players = new Map<string, PlayerData>();
  readonly calls: string[] = [];
  /** When set, every lookup is unavailable with this reason. */
  unavailable: string | null = null;
  remainingDay: number | null = 4000;
  remainingMinute: number | null = 50;

  /** A player the fake knows. Defaults: FC10, state 1234, ELM R3. */
  add(player: Partial<PlayerData> & { fid: string }): PlayerData {
    const full: PlayerData = {
      nickname: `Chief${player.fid.slice(-3)}`,
      furnaceLevel: 80,
      kid: 1234,
      allianceTag: 'ELM',
      allianceRank: 'R3',
      ...player,
    };
    this.players.set(full.fid, full);
    return full;
  }

  async lookup(fid: string): Promise<LookupResult> {
    this.calls.push(fid);
    const quota = { remainingMinute: this.remainingMinute, remainingDay: this.remainingDay };
    if (this.unavailable !== null) return { status: 'unavailable', reason: this.unavailable, quota };
    const player = this.players.get(fid);
    return player ? { status: 'found', player: { ...player }, quota } : { status: 'not_found', quota };
  }
}
