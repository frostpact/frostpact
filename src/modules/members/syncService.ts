import { minuteLimitReached, type PlayerData } from '../../adapters/playerData.ts';
import type { Alliance } from '../structure/allianceRepo.ts';
import { bestEffort, bestEffortValue } from './bestEffort.ts';
import type { MembersDeps } from './deps.ts';
import type { DueAccount } from './memberRepo.ts';
import { discordNickname, sameTag } from './rules.ts';
import { membersStrings as s } from './strings.ts';
import type { AccountKind } from './types.ts';
import { plain } from './ui.ts';

export const SYNC_MAIN_JOB = 'members.sync_main';
export const SYNC_FARMS_JOB = 'members.sync_farms';
export const QUOTA_FLOOR = 500;
export const MISMATCH_ALERT_DAYS = 2;
/** After the per-minute limit of Whiteout Stats the sync goes on this much later (the limit resets every minute). */
export const MINUTE_LIMIT_RETRY_MS = 90_000;
/** The next batch of a long sync. */
const NEXT_BATCH_MS = 60_000;

const HOUR_MS = 3_600_000;
/** Accounts synced more recently than this are skipped. */
const FRESH_MS: Record<AccountKind, number> = { main: 20 * HOUR_MS, farm: 6 * 24 * HOUR_MS };

export interface SyncOptions {
  batch?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface SyncReport {
  checked: number;
  stopped: 'quota' | 'unavailable' | 'minute_limit' | null;
  more: boolean;
  /** When `more`: the time the sync goes on, for the job to leave its follow-up (`<job>:more`). */
  nextRunAt: Date | null;
}

/** Jobs members.sync_main (daily) and members.sync_farms (weekly). */
export class SyncService {
  private readonly deps: MembersDeps;
  private readonly batch: number;
  private readonly delayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(deps: MembersDeps, opts: SyncOptions = {}) {
    this.deps = deps;
    this.batch = opts.batch ?? 150;
    this.delayMs = opts.delayMs ?? 1500;
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  syncMains(now = new Date()): Promise<SyncReport> {
    return this.run('main', now);
  }

  syncFarms(now = new Date()): Promise<SyncReport> {
    return this.run('farm', now);
  }

  private async run(kind: AccountKind, now: Date): Promise<SyncReport> {
    const due = await this.deps.repo.dueForSync(kind, new Date(now.getTime() - FRESH_MS[kind]), this.batch);
    const alliances = new Map((await this.deps.alliances.list()).map((a) => [a.id, a]));
    const report: SyncReport = { checked: 0, stopped: null, more: false, nextRunAt: null };
    for (const [index, account] of due.entries()) {
      if (index > 0) await this.sleep(this.delayMs);
      const result = await this.deps.provider.lookup(account.fid);
      if (result.status === 'unavailable') {
        if (minuteLimitReached(result)) {
          report.stopped = 'minute_limit';
          const { remainingMinute, remainingDay } = result.quota;
          this.deps.logger.info(
            { kind, remainingMinute, remainingDay },
            'Whiteout Stats minute limit reached: sync goes on shortly',
          );
        } else {
          report.stopped = 'unavailable';
          await this.deps.audit.notify(s.syncUnavailable(result.reason));
        }
        break;
      }
      report.checked++;
      if (result.status === 'not_found') await this.deps.repo.touchSynced(account.fid, now);
      else if (kind === 'farm') await this.deps.repo.updateFarmKid(account.fid, result.player.kid, now);
      else await this.updateMain(account, result.player, alliances.get(account.allianceId), now);
      const left = result.quota.remainingDay;
      if (left !== null && left < QUOTA_FLOOR) {
        report.stopped = 'quota';
        this.deps.logger.info({ left }, 'Whiteout Stats daily quota is low: sync paused');
        break;
      }
    }
    const nextInMs =
      report.stopped === 'minute_limit'
        ? MINUTE_LIMIT_RETRY_MS
        : report.stopped === null && due.length === this.batch
          ? NEXT_BATCH_MS
          : null;
    if (nextInMs !== null) {
      report.more = true;
      report.nextRunAt = new Date(now.getTime() + nextInMs);
    }
    return report;
  }

  private async updateMain(
    account: DueAccount,
    player: PlayerData,
    alliance: Alliance | undefined,
    now: Date,
  ): Promise<void> {
    const mismatch = alliance !== undefined && !sameTag(player.allianceTag, alliance.tag);
    const days = mismatch ? account.allianceMismatchDays + 1 : 0;
    await this.deps.repo.updateMainSync(
      account.fid,
      {
        nickname: player.nickname,
        furnaceLevel: player.furnaceLevel,
        kid: player.kid,
        ingameAllianceTag: player.allianceTag,
        ingameRank: player.allianceRank,
      },
      days,
      now,
    );
    if (!alliance) return;
    const gw = this.deps.gateway();
    const { logger } = this.deps;
    // No Discord nickname to sync for a person without Discord.
    const { discordUserId } = account;
    if (player.nickname !== account.nickname && discordUserId !== null) {
      await bestEffort(logger, 'nickname sync', () =>
        gw.setNickname(discordUserId, discordNickname(alliance.tag, player.nickname)),
      );
    }
    if (days === MISMATCH_ALERT_DAYS) {
      const staff = await bestEffortValue(logger, 'staff channel', () =>
        this.deps.setup.channelId('staff', alliance.id),
      );
      if (staff) {
        // Without Discord the alert names the person by nickname, with no mention.
        const who = await this.deps.identities.discordText({ id: account.identityId, discordUserId });
        await bestEffort(logger, 'mismatch alert', () =>
          gw.sendMessage(staff, {
            content: s.mismatchAlert(who, plain(player.nickname), player.allianceTag, alliance.tag),
            allowedMentions: { parse: [] },
          }),
        );
      }
    }
  }
}
