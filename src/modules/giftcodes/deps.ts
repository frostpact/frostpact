import { CenturyGamesRedeemer } from '../../adapters/centurygames.ts';
import { WhiteoutSurvivalDevSource } from '../../adapters/codesource.ts';
import type { GiftCodeRedeemer, GiftCodeSource } from '../../adapters/giftCodes.ts';
import type { AuditLog } from '../../core/audit.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { IdentityRepo } from '../../core/identity/identityRepo.ts';
import type { Logger } from '../../core/logger.ts';
import type { ModuleContext } from '../../core/module.ts';
import type { Scheduler } from '../../core/scheduler.ts';
import { userAgent } from '../../core/userAgent.ts';
import { AccountService } from '../members/accountService.ts';
import { createMembersDeps } from '../members/deps.ts';
import type { SetupService } from '../structure/setupService.ts';
import { GiftCodeRepo } from './giftCodeRepo.ts';
import { POLL_EVERY_MIN } from './limits.ts';

/** Everything the gift code services use. */
export interface GiftcodesDeps {
  repo: GiftCodeRepo;
  /** The client of the game; null without GIFTCODE_SIGN_KEY: new codes are only posted. */
  redeemer: GiftCodeRedeemer | null;
  source: GiftCodeSource;
  /** From the members module: turning gift codes on and off. */
  accounts: AccountService;
  setup: SetupService;
  gateway: () => GuildGateway;
  audit: AuditLog;
  /** Names the people of a stored text where the guard of the gateway does not look: the replies to interactions. */
  identities: IdentityRepo;
  scheduler: Scheduler;
  logger: Logger;
  /** GIFTCODE_CANARY_FID. */
  canaryFid: string | undefined;
  /** GIFTCODE_DELAY_MS. */
  delayMs: number;
  /** GIFTCODE_BACKFILL_DAYS. */
  backfillDays: number;
  /** The time; the tests move it by hand. */
  clock: () => Date;
  /** The pause between two requests; the tests move the clock instead. */
  sleep: (ms: number) => Promise<void>;
  /** 0 ≤ n < 1, for the jitter. */
  random: () => number;
}

/**
 * The gift code services' dependencies, for the giftcodes module and for the staff panel.
 * Every part is stateless, so each module can build its own; only the giftcodes module registers the jobs.
 */
export function createGiftcodesDeps(ctx: ModuleContext): GiftcodesDeps {
  const { config } = ctx;
  const signKey = config.giftcodeSignKey;
  return {
    repo: new GiftCodeRepo(ctx.db),
    redeemer:
      signKey === undefined
        ? null
        : new CenturyGamesRedeemer({
            userAgent: userAgent(config.gitSha, 'alliance gift code redeemer; one request at a time'),
            signKey,
          }),
    source: new WhiteoutSurvivalDevSource({
      userAgent: userAgent(config.gitSha, `alliance gift code feed; every ${POLL_EVERY_MIN} minutes`),
    }),
    accounts: new AccountService(createMembersDeps(ctx)),
    setup: ctx.setup,
    gateway: ctx.gateway,
    audit: ctx.audit,
    identities: ctx.identities,
    scheduler: ctx.scheduler,
    logger: ctx.logger,
    canaryFid: config.giftcodeCanaryFid,
    delayMs: config.giftcodeDelayMs,
    backfillDays: config.giftcodeBackfillDays,
    clock: () => new Date(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
  };
}
