import type { GiftCodeRedeemer, RedeemResult } from '../../adapters/giftCodes.ts';
import { bestEffort } from '../../core/bestEffort.ts';
import type { MessagePayloadLike } from '../../core/gateway/types.ts';
import type { JobOutcome } from '../../core/scheduler.ts';
import type { GiftcodesDeps } from './deps.ts';
import { UNKNOWN_LIMIT } from './limits.ts';
import { noStateDm, progressMessage, rejectedMessage, totalOf, wrongStateDm } from './render.ts';
import {
  backfillSince,
  canaryOutcome,
  JITTER_MS,
  PROGRESS_EVERY,
  rowOutcome,
  RUN_BUDGET_MS,
  streakAfter,
} from './rules.ts';
import { giftcodesStrings as s } from './strings.ts';
import type { ClosedStatus, DueRedemption, GiftCodeRow, TargetAccount } from './types.ts';

/** The job that works through the queue: it runs again by itself while there is work. */
export const REDEEM_JOB = 'giftcodes.redeem_batch';

type Step =
  /** Nothing is due now. */
  | { kind: 'idle' }
  /** The whole queue waits until then (rate limit, server trouble). */
  | { kind: 'hold'; until: Date }
  /** One item handled; `requested` when a request went to the game (the next one waits GIFTCODE_DELAY_MS). */
  | { kind: 'done'; requested: boolean };

/**
 * The serial redemption queue: new codes are tried on the canary, then every pending row is
 * redeemed, one request at a time, GIFTCODE_DELAY_MS plus a jitter apart. Every answer is saved before the next
 * request, so a new run (after a restart too) goes on from the first row still pending.
 */
export class RedeemWorker {
  private readonly deps: GiftcodesDeps;

  constructor(deps: GiftcodesDeps) {
    this.deps = deps;
  }

  /**
   * One run of the job: until nothing is due, the queue pauses, RUN_BUDGET_MS has gone by or the bot is stopping. A
   * stop ends the run before the next request, and the job asks to run again: after the restart it goes on.
   */
  async run(): Promise<JobOutcome | undefined> {
    // Without GIFTCODE_SIGN_KEY nothing is redeemed: a job left from a start with the key ends here.
    if (this.deps.redeemer === null) return undefined;
    const { repo, clock, scheduler } = this.deps;
    const started = clock().getTime();
    await repo.backfill(backfillSince(clock(), this.deps.backfillDays), clock());
    for (;;) {
      if (scheduler.stopping()) return { runAgainAt: clock() };
      if ((await repo.queue()).paused) return undefined;
      const step = await this.step(clock());
      if (step.kind === 'idle') {
        const at = await repo.nextWakeUp(clock());
        return at ? { runAgainAt: at } : undefined;
      }
      if (step.kind === 'hold') return { runAgainAt: step.until };
      if (!step.requested) continue;
      const gap = this.deps.delayMs + Math.floor(this.deps.random() * JITTER_MS);
      const next = clock().getTime() + gap;
      if (next - started >= RUN_BUDGET_MS) return { runAgainAt: new Date(next) };
      await this.deps.sleep(gap);
    }
  }

  private async step(now: Date): Promise<Step> {
    const { repo } = this.deps;
    const code = await repo.nextValidating(now);
    if (code) {
      const canary = await this.canary();
      if (canary?.kid === null) {
        await this.pause(s.pauseCanaryNoState(canary.fid), now);
        return { kind: 'done', requested: false };
      }
      if (canary) return this.validate(code, { fid: canary.fid, kid: canary.kid }, now);
      // Without a canary (nobody has gift codes on) new codes wait.
    }
    const due = await repo.nextDue(now);
    return due ? this.redeem(due, now) : { kind: 'idle' };
  }

  /**
   * GIFTCODE_CANARY_FID with its state, else the first account with gift codes on. A registered canary
   * uses its own state (none: the queue pauses); one that is not registered uses the state of the main alliance.
   */
  private async canary(): Promise<{ fid: string; kid: number | null } | null> {
    const { repo, canaryFid } = this.deps;
    if (canaryFid) {
      const account = await repo.account(canaryFid);
      return { fid: canaryFid, kid: account ? account.kid : await repo.mainAllianceKid() };
    }
    const first = await repo.firstEligible();
    return first ? { fid: first.fid, kid: first.kid } : null;
  }

  /** The client of the game: run() never goes on without one. */
  private redeemer(): GiftCodeRedeemer {
    if (this.deps.redeemer === null) throw new Error('no gift code redeemer: GIFTCODE_SIGN_KEY is not set');
    return this.deps.redeemer;
  }

  private async validate(code: GiftCodeRow, canary: { fid: string; kid: number }, now: Date): Promise<Step> {
    const { repo } = this.deps;
    const redeemer = this.redeemer();
    const attempts = code.attempts + 1;
    const result = await redeemer.redeem({ fid: canary.fid, kid: canary.kid, code: code.code });
    this.deps.logger.debug(
      { code: code.code, fid: canary.fid, canary: true, result: result.kind },
      'gift code request',
    );
    const outcome = canaryOutcome(result, attempts, { code: code.code, ...canary });
    let step: Step = { kind: 'done', requested: true };
    switch (outcome.kind) {
      case 'activate':
        await repo.activate(code.code, now);
        // The canary's own row (when it has gift codes on) is already answered: no second request.
        await repo.finishRow(code.code, canary.fid, outcome.status, outcome.error, 1, now);
        // Done at once when the canary is the only account with gift codes on: these are the last counts.
        await this.showProgress(code.code, await repo.completeIfDone(code.code));
        break;
      case 'close':
        await repo.closeCode(code.code, outcome.status, now);
        await this.announceRejected(code, outcome.status);
        break;
      case 'retry':
        await repo.retryCanary(code.code, attempts, new Date(now.getTime() + outcome.delayMs));
        if (outcome.holdMs > 0) step = { kind: 'hold', until: new Date(now.getTime() + outcome.holdMs) };
        break;
      case 'pause':
        await this.pause(outcome.reason, now);
        break;
    }
    await this.track(result, now);
    return step;
  }

  private async redeem(due: DueRedemption, now: Date): Promise<Step> {
    const { repo } = this.deps;
    const redeemer = this.redeemer();
    if (!due.eligible) {
      // Gift codes turned off, or no longer an approved member: no request.
      await repo.dropRow(due.code, due.fid);
      await this.afterRow(due.code);
      return { kind: 'done', requested: false };
    }
    if (due.kid === null) {
      await repo.finishRow(due.code, due.fid, 'skipped', 'state unknown', due.attempts, now);
      await this.dm(due, noStateDm(due.code, due.nickname, due.fid));
      await this.afterRow(due.code);
      return { kind: 'done', requested: false };
    }
    const attempts = due.attempts + 1;
    const result = await redeemer.redeem({ fid: due.fid, kid: due.kid, code: due.code });
    this.deps.logger.debug({ code: due.code, fid: due.fid, result: result.kind }, 'gift code request');
    const outcome = rowOutcome(result, attempts);
    let step: Step = { kind: 'done', requested: true };
    switch (outcome.kind) {
      case 'finish':
        await repo.finishRow(due.code, due.fid, outcome.status, outcome.error, attempts, now);
        if (result.kind === 'wrong_state') {
          await this.dm(due, wrongStateDm(due.code, due.nickname, due.fid, due.kid));
        }
        await this.afterRow(due.code);
        if (outcome.holdMs > 0) step = { kind: 'hold', until: new Date(now.getTime() + outcome.holdMs) };
        break;
      case 'retry':
        await repo.retryRow(
          due.code,
          due.fid,
          outcome.error,
          attempts,
          new Date(now.getTime() + outcome.delayMs),
          now,
        );
        if (outcome.holdMs > 0) step = { kind: 'hold', until: new Date(now.getTime() + outcome.holdMs) };
        break;
      case 'close_code':
        await repo.closeCode(due.code, outcome.status, now);
        await this.showProgress(due.code, true);
        break;
      case 'pause':
        await this.pause(outcome.reason, now);
        break;
    }
    await this.track(result, now);
    return step;
  }

  /** Unknown answers in a row: at UNKNOWN_LIMIT the queue pauses itself. */
  private async track(result: RedeemResult, now: Date): Promise<void> {
    const { repo } = this.deps;
    const before = (await repo.queue()).unknownStreak;
    const after = streakAfter(result, before);
    if (after !== before) await repo.setUnknownStreak(after);
    if (after >= UNKNOWN_LIMIT && result.kind === 'unknown')
      await this.pause(s.pauseUnknown(result.detail), now);
  }

  private async pause(reason: string, now: Date): Promise<void> {
    if (!(await this.deps.repo.pause(reason, now))) return;
    this.deps.logger.warn({ reason }, 'gift code queue paused');
    await this.deps.audit.record({
      actorId: null,
      action: 'giftcode.pause',
      target: 'gift code queue',
      details: { reason },
    });
  }

  /** After a row is closed: the code may be done; the progress message every PROGRESS_EVERY accounts and at the end. */
  private async afterRow(code: string): Promise<void> {
    const { repo } = this.deps;
    const done = await repo.completeIfDone(code);
    const counts = await repo.counts(code);
    const handled = totalOf(counts) - counts.pending;
    if (done || (handled > 0 && handled % PROGRESS_EVERY === 0)) await this.showProgress(code, done);
  }

  /**
   * Posts or edits the one progress message of the code in #gift-codes; Discord trouble never stops the queue.
   * `final`: the code is done or closed, these are the last counts. A failed last edit is tried once more; a failed
   * post is not, so the message is never posted twice.
   */
  private async showProgress(code: string, final: boolean): Promise<void> {
    const { repo, setup, gateway, logger } = this.deps;
    await bestEffort(logger, 'gift code progress message', async () => {
      const row = await repo.getCode(code);
      const channelId = await setup.channelId('gift-codes', null);
      if (!row || !channelId) return false;
      const payload = progressMessage(row, await repo.counts(code));
      const messageId = row.progressMessageId;
      if (messageId) {
        const edit = () => gateway().editMessage(channelId, messageId, payload);
        const edited = final
          ? await edit().catch((err: unknown) => {
              logger.warn({ err, code }, 'gift code progress edit failed, trying once more');
              return edit();
            })
          : await edit();
        if (edited) return true;
      }
      // First message, or the old one was deleted by hand.
      await repo.setProgressMessage(code, await gateway().sendMessage(channelId, payload));
      return true;
    });
  }

  private async announceRejected(code: GiftCodeRow, status: ClosedStatus): Promise<void> {
    const { setup, gateway, logger } = this.deps;
    await bestEffort(logger, 'gift code announcement', async () => {
      const channelId = await setup.channelId('gift-codes', null);
      if (!channelId) return false;
      await gateway().sendMessage(channelId, rejectedMessage(code, status));
      return true;
    });
  }

  private async dm(to: TargetAccount, payload: MessagePayloadLike): Promise<void> {
    // A person without Discord (a portal member) has no DMs to receive.
    const { discordUserId } = to;
    if (discordUserId === null) return;
    await bestEffort(this.deps.logger, 'gift code DM', () =>
      this.deps.gateway().sendDm(discordUserId, payload),
    );
  }
}
