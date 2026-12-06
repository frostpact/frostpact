import type { TranslationResult } from '../../adapters/translation.ts';
import { AiAlerts, type CallHealth } from '../../core/ai/alerts.ts';
import type { AiCallDetails, AiOutcome } from '../../core/ai/ledger.ts';
import type { AiFeatureSettings } from '../../core/ai/settings.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { TranslateDeps } from './deps.ts';
import { cacheCutoff, hasWords, HOUR_MS, sourceHash } from './rules.ts';
import { translateStrings as s } from './strings.ts';
import type { TranslateOutcome, TranslateRequest } from './types.ts';

/** The daily cleanup. */
export const PURGE_JOB = 'translate.purge_cache';
export const PURGE_EVERY_MS = 24 * HOUR_MS;

/** The feature of the translations in ai_settings, ai_calls and ai_usage. */
const FEATURE = 'translate';

function outcomeOf(result: TranslationResult): TranslateOutcome {
  switch (result.kind) {
    case 'translated':
      return { kind: 'translated', text: result.text, sourceLanguage: result.sourceLanguage, cached: false };
    case 'already_in_target':
      return { kind: 'already', cached: false };
    case 'refused':
      return { kind: 'refused' };
    case 'truncated':
      return { kind: 'too_long' };
    case 'invalid':
      return { kind: 'failed' };
    case 'unavailable':
    case 'misconfigured':
      return { kind: 'unavailable' };
  }
}

/** The outcome of the row of ai_calls for an answer of the model or a failure. */
export function callOutcome(result: TranslationResult): AiOutcome {
  switch (result.kind) {
    case 'translated':
    case 'already_in_target':
      return result.usage.fallback ? 'fallback' : 'ok';
    case 'refused':
      return 'refused';
    case 'truncated':
      return 'truncated';
    case 'invalid':
      return 'invalid';
    case 'unavailable':
    case 'misconfigured':
      return 'error';
  }
}

/**
 * One translation, the same for the three ways of asking: no words → nothing; then the settings of the moment (model,
 * effort, budget, hourly limit), the kept translation of a message → no call; then the monthly budget, the hourly
 * limit of the person, the call, its row in ai_calls with its cost, and the result kept for the message. Every request
 * with words leaves a row in ai_calls. Both checks run before the call, without a lock:
 * - the hourly limit counts a request before the call (`addRequest`), so the calls in flight are already counted;
 *   only requests of one user that read `requestsSince` together, before either `addRequest`, can go past it;
 * - the budget counts a call only when its answer comes back (`ledger.record`), so the calls in flight can take the
 *   month past it, each by its input plus at most MAX_TOKENS of output.
 */
export class TranslateService {
  private readonly deps: TranslateDeps;
  private readonly stopwatch: () => number;
  private readonly alerts: AiAlerts;

  constructor(deps: TranslateDeps) {
    this.deps = deps;
    this.stopwatch = deps.stopwatch ?? (() => performance.now());
    this.alerts = new AiAlerts({
      feature: FEATURE,
      ledger: deps.ledger,
      audit: deps.audit,
      texts: {
        budgetWarning: s.budgetWarning,
        budgetReached: s.budgetReached,
        misconfigured: s.misconfigured,
        outage: s.outage,
      },
    });
  }

  async translate(req: TranslateRequest): Promise<TranslateOutcome> {
    const { repo, translator } = this.deps;
    const now = this.deps.clock();
    if (!hasWords(req.text)) return this.done(req, { kind: 'nothing' });
    const settings = await this.deps.settings();
    const hash = sourceHash(req.text);
    if (req.message) {
      const hit = await repo.cached(req.message.id, req.targetLanguage, hash);
      if (hit) {
        const outcome: TranslateOutcome = hit.alreadyInTarget
          ? { kind: 'already', cached: true }
          : { kind: 'translated', text: hit.text, sourceLanguage: hit.sourceLang, cached: true };
        await this.log(req, settings, now, 'ok', hit.sourceLang, true);
        return this.done(req, outcome);
      }
    }
    if (!(await this.alerts.withinBudget(settings.monthlyBudgetUsd, now))) {
      await this.log(req, settings, now, 'budget');
      return this.done(req, { kind: 'budget' });
    }
    const perHour = settings.userLimitPerHour;
    const recent = await repo.requestsSince(req.identityId, new Date(now.getTime() - HOUR_MS));
    if (recent >= perHour) {
      await this.log(req, settings, now, 'rate_limited');
      return this.done(req, { kind: 'limited', perHour });
    }
    await repo.addRequest(req.identityId, now);
    const started = this.stopwatch();
    const result = await translator.translate(
      { text: req.text, targetLanguage: req.targetLanguage },
      { model: settings.model, effort: settings.effort },
    );
    const durationMs = Math.round(this.stopwatch() - started);
    // The model answered or failed: whatever fails from here on, the user still gets the answer.
    await this.afterCall('cost', result, () => this.spend(req, settings, result, durationMs, now));
    await this.afterCall('alerts', result, () => this.alerts.watch(healthOf(result), now));
    const { message } = req;
    if (message && (result.kind === 'translated' || result.kind === 'already_in_target')) {
      await this.afterCall('cache', result, () =>
        repo.keep({
          messageId: message.id,
          targetLang: req.targetLanguage,
          authorId: message.authorId,
          sourceHash: hash,
          sourceLang: result.sourceLanguage,
          alreadyInTarget: result.kind === 'already_in_target',
          text: result.kind === 'translated' ? result.text : '',
          createdAt: now,
        }),
      );
    }
    return this.done(req, outcomeOf(result), result);
  }

  /** The daily job: translations older than 30 days, requests and claims older than a day. */
  async purge(now: Date): Promise<void> {
    const gone = await this.deps.repo.purge(cacheCutoff(now), new Date(now.getTime() - 24 * HOUR_MS));
    this.deps.logger.info(gone, 'translation cache purged');
  }

  /** Delete my data and /unregister (members module). */
  async eraseUser(identityId: IdentityId): Promise<void> {
    await this.deps.repo.eraseUser(identityId);
  }

  /** How a request was asked and its languages: never its text. */
  private details(req: TranslateRequest, source: string | null, cached: boolean): AiCallDetails {
    return { mode: req.mode, source, target: req.targetLanguage, cached };
  }

  /** The row of a request that never reached the model (the cache, the budget, the hourly limit): best effort. */
  private async log(
    req: TranslateRequest,
    settings: AiFeatureSettings,
    at: Date,
    outcome: AiOutcome,
    source: string | null = null,
    cached = false,
  ): Promise<void> {
    try {
      await this.deps.ledger.record({
        at,
        feature: FEATURE,
        model: settings.model,
        effort: settings.effort,
        identityId: req.identityId,
        outcome,
        usage: null,
        durationMs: null,
        details: this.details(req, source, cached),
      });
    } catch (err) {
      this.deps.logger.warn({ err, outcome }, 'could not save the AI call');
    }
  }

  /** The row of the call and its cost added to the month, in one transaction; then the alerts of the budget. */
  private async spend(
    req: TranslateRequest,
    settings: AiFeatureSettings,
    result: TranslationResult,
    durationMs: number,
    now: Date,
  ): Promise<void> {
    const source =
      result.kind === 'translated' || result.kind === 'already_in_target' ? result.sourceLanguage : null;
    const { month } = await this.deps.ledger.record({
      at: now,
      feature: FEATURE,
      model: settings.model,
      effort: settings.effort,
      identityId: req.identityId,
      outcome: callOutcome(result),
      usage: 'usage' in result ? result.usage : null,
      durationMs,
      details: this.details(req, source, false),
    });
    await this.alerts.spent(month, settings.monthlyBudgetUsd, now);
  }

  /**
   * A step after the model answered (the spending, the alerts, the kept translation): when it fails, a warning with
   * the tokens of the call, which may be paid but not counted in the budget; the user still gets the answer.
   */
  private async afterCall(
    step: 'cost' | 'alerts' | 'cache',
    result: TranslationResult,
    fn: () => Promise<void>,
  ): Promise<void> {
    try {
      await fn();
    } catch (err) {
      const usage = 'usage' in result ? result.usage : undefined;
      this.deps.logger.warn(
        {
          err,
          step,
          result: result.kind,
          inputTokens: usage?.inputTokens,
          outputTokens: usage?.outputTokens,
          costUsd: usage?.costUsd,
        },
        // A call that failed before the model answered (unavailable, misconfigured) cost nothing: do not call it paid.
        usage ? 'could not save after a paid model call' : 'could not save after a model call',
      );
    }
  }

  /** One log line per translation: ids, language, outcome and tokens, never the text. */
  private done(
    req: TranslateRequest,
    outcome: TranslateOutcome,
    result?: TranslationResult,
  ): TranslateOutcome {
    const usage = result && 'usage' in result ? result.usage : undefined;
    this.deps.logger.info(
      {
        mode: req.mode,
        identityId: req.identityId,
        messageId: req.message?.id,
        targetLanguage: req.targetLanguage,
        outcome: outcome.kind,
        cached: 'cached' in outcome ? outcome.cached : undefined,
        result: result?.kind,
        reason: result && 'reason' in result ? result.reason : undefined,
        category: result?.kind === 'refused' ? result.category : undefined,
        inputTokens: usage?.inputTokens,
        outputTokens: usage?.outputTokens,
        costUsd: usage?.costUsd,
      },
      'translation',
    );
    return outcome;
  }
}

/** What the alerts need of a translation: an answer, a configuration the API rejected, or no answer. */
function healthOf(result: TranslationResult): CallHealth {
  if (result.kind === 'misconfigured') return { kind: 'misconfigured', reason: result.reason };
  if (result.kind === 'unavailable') return { kind: 'unavailable' };
  return { kind: 'answered' };
}
