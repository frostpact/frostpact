import type { AuditLog } from '../audit.ts';
import { monthOf, type AiLedger, type MonthUsage } from './ledger.ts';
import type { AiFeature } from './settings.ts';

const HOUR_MS = 3_600_000;
/** #bot-log hears once a month when this share of the budget is spent (80%), in percent. */
export const WARN_PERCENT = 80;
/** #bot-log hears when the service has failed for longer than this (15 minutes). */
export const OUTAGE_ALERT_MS = 15 * 60_000;
/** At most one #bot-log alert an hour about a rejected configuration (key, workspace). */
export const CONFIG_ALERT_EVERY_MS = HOUR_MS;

/** Dollars in whole millionths: `ai_usage.cost_usd` keeps six decimals, so a month's spending is a whole number here. */
export function microUsd(amount: number): number {
  return Math.round(amount * 1_000_000);
}

/** The spending reached WARN_PERCENT of the budget, compared in whole millionths of a dollar, not in floating point. */
export function reachedWarnShare(spentUsd: number, budgetUsd: number): boolean {
  return microUsd(spentUsd) * 100 >= microUsd(budgetUsd) * WARN_PERCENT;
}

/** Dollars as #bot-log shows them: cents, or four decimals below a dollar (a test budget). */
export function usd(amount: number): string {
  return amount.toFixed(amount < 1 ? 4 : 2);
}

/** The texts #bot-log gets for one feature. */
export interface AiAlertTexts {
  budgetWarning: (spent: string, budget: string) => string;
  budgetReached: (budget: string) => string;
  misconfigured: (reason: string) => string;
  outage: string;
}

/** What a call to the model came to, as the alerts see it. */
export type CallHealth =
  { kind: 'answered' } | { kind: 'misconfigured'; reason: string } | { kind: 'unavailable' };

export interface AiAlertsDeps {
  feature: AiFeature;
  ledger: AiLedger;
  audit: Pick<AuditLog, 'notify'>;
  texts: AiAlertTexts;
}

/**
 * The alerts of one feature in #bot-log: 80% of the monthly budget and the budget spent (once a month each, marked in
 * ai_usage), a configuration the API rejects (at most once an hour) and an outage longer than 15 minutes (once). The
 * last two are kept in memory, per process.
 */
export class AiAlerts {
  private readonly d: AiAlertsDeps;
  /** The first failure of the current outage; null while the model answers. */
  private unavailableSince: Date | null = null;
  private outageReported = false;
  private configReportedAt: Date | null = null;

  constructor(d: AiAlertsDeps) {
    this.d = d;
  }

  /** False once the month's spending of the feature reached the budget; #bot-log hears it once. */
  async withinBudget(budgetUsd: number, now: Date): Promise<boolean> {
    const month = monthOf(now);
    const spent = (await this.d.ledger.usage(month, this.d.feature))?.costUsd ?? 0;
    if (spent < budgetUsd) return true;
    await this.reportExhausted(month, budgetUsd, now);
    return false;
  }

  /** After a call is recorded: the warning at 80% and the "spent" alert. */
  async spent(month: MonthUsage | null, budgetUsd: number, now: Date): Promise<void> {
    if (!month) return;
    const { ledger, feature, texts } = this.d;
    if (reachedWarnShare(month.costUsd, budgetUsd) && (await ledger.markWarned(month.month, feature, now))) {
      await this.alert(month.month, 'warned', now, texts.budgetWarning(usd(month.costUsd), usd(budgetUsd)));
    }
    if (month.costUsd >= budgetUsd) await this.reportExhausted(month.month, budgetUsd, now);
  }

  /** #bot-log hears of a rejected configuration (at most once an hour) and of an outage longer than 15 minutes. */
  async watch(health: CallHealth, now: Date): Promise<void> {
    const { audit, texts } = this.d;
    if (health.kind === 'misconfigured') {
      const last = this.configReportedAt;
      if (last === null || now.getTime() - last.getTime() >= CONFIG_ALERT_EVERY_MS) {
        this.configReportedAt = now;
        await audit.notify(texts.misconfigured(health.reason));
      }
      return;
    }
    if (health.kind === 'answered') {
      this.unavailableSince = null;
      this.outageReported = false;
      return;
    }
    this.unavailableSince ??= now;
    if (!this.outageReported && now.getTime() - this.unavailableSince.getTime() > OUTAGE_ALERT_MS) {
      this.outageReported = true;
      await audit.notify(texts.outage);
    }
  }

  /**
   * The "budget spent" alert goes out once a month and in the background: every ask refused for the budget comes
   * here, and none waits for #bot-log (up to 10 s) or posts it again, also when #bot-log did not take it (notify
   * logs that).
   */
  private async reportExhausted(month: string, budgetUsd: number, now: Date): Promise<void> {
    if (await this.d.ledger.markExhausted(month, this.d.feature, now)) {
      void this.d.audit.notify(this.d.texts.budgetReached(usd(budgetUsd)));
    }
  }

  /**
   * Posts an alert of the budget already marked for the month. When #bot-log does not take it, the mark goes and the
   * next use tries again. Hypothesis, not reproduced: the sink of the app gives up after 10 s while Discord may still
   * deliver the post, and the alert then shows twice.
   */
  private async alert(month: string, alert: 'warned' | 'exhausted', at: Date, text: string): Promise<void> {
    if (!(await this.d.audit.notify(text)))
      await this.d.ledger.releaseAlert(month, this.d.feature, alert, at);
  }
}
