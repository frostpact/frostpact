import { randomUUID } from 'node:crypto';
import type { Writer, WritingKind, WritingRequest, WritingResult } from '../../adapters/writing.ts';
import { AiAlerts, type CallHealth } from '../../core/ai/alerts.ts';
import type { AiCallDetails, AiLedger, AiOutcome } from '../../core/ai/ledger.ts';
import type { AiFeatureSettings } from '../../core/ai/settings.ts';
import type { AuditLog } from '../../core/audit.ts';
import type { CreditAction } from '../../core/credits/store.ts';
import type { CreditsService } from '../../core/credits/service.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { Logger } from '../../core/logger.ts';
import { checkAnswer } from './answer.ts';
import type { DraftRow, WritingDrafts, WritingOrigin } from './drafts.ts';
import type { WritingLanguage } from './languages.ts';
import { writingStrings as s } from './strings.ts';

export const PURGE_DRAFTS_JOB = 'writing.purge_drafts';
export const PURGE_DRAFTS_EVERY_MS = 3_600_000;

const FEATURE = 'writing';
const HOUR_MS = 3_600_000;

export interface WritingDeps {
  writer: Writer;
  drafts: WritingDrafts;
  /** The rows of ai_calls and the spending of the month (ai_usage). */
  ledger: AiLedger;
  /** #bot-log. */
  audit: Pick<AuditLog, 'notify'>;
  logger: Logger;
  /** Model, effort, monthly budget and hourly limit, read at every request: Settings → AI, else the environment. */
  settings: () => Promise<AiFeatureSettings>;
  clock: () => Date;
  /** Milliseconds for the duration of a call; performance.now by default, the tests freeze it. */
  stopwatch?: () => number;
  /** The credits of a hosted installation: a draft is reserved before the call, spent when saved. null: free of charge. */
  credits?: Pick<CreditsService, 'reserve' | 'release' | 'commit'> | null;
}

/** One request, from the portal or /draft, after its own checks (permission, tags, images, the post). */
export interface WriteRequest {
  identityId: IdentityId;
  origin: WritingOrigin;
  forumId: string;
  postId: string | null;
  language: WritingLanguage;
  /** What the model gets; a new post carries the tags the person may choose and the title of the author. */
  input: WritingRequest;
  /** An update: the messages of the post given to the model, with their row ids. */
  current: { id: string; content: string }[] | null;
}

/** A draft as the portal and /draft show it. */
export interface WritingDraft {
  id: string;
  kind: WritingKind;
  origin: WritingOrigin;
  forumId: string;
  postId: string | null;
  language: WritingLanguage;
  title: string | null;
  tagIds: string[];
  messages: string[];
  changes: string[];
  questions: string[];
  current: { id: string; content: string }[] | null;
  createdAt: Date;
  expiresAt: Date;
  publishedPostId: string | null;
}

export type WriteOutcome =
  | { kind: 'written'; draft: WritingDraft }
  /** The budget of the month is spent: back on `until` (the first day of the next month, UTC). */
  | { kind: 'budget'; until: Date }
  | { kind: 'limited'; retryAfterSeconds: number }
  /** Another request of the person is still running. */
  | { kind: 'busy' }
  /** The credits of the installation cannot pay for this draft (a screenshot costs more). */
  | { kind: 'no_credits' }
  | { kind: 'refused' }
  /** Cut, or not a post within the rules: "Try again with shorter notes." */
  | { kind: 'invalid' }
  | { kind: 'unavailable' };

function draftOf(row: DraftRow): WritingDraft {
  const p = row.payload;
  return {
    id: row.id,
    kind: row.kind,
    origin: row.origin,
    forumId: row.forumId,
    postId: row.postId,
    language: p.language as WritingLanguage,
    title: p.title,
    tagIds: p.tagIds,
    messages: p.messages,
    changes: p.changes,
    questions: p.questions,
    current: p.current,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    publishedPostId: row.publishedPostId,
  };
}

/** The outcome of the row of ai_calls: an answer the rules refused is `invalid`. */
function callOutcome(result: WritingResult, kept: boolean): AiOutcome {
  switch (result.kind) {
    case 'written':
      if (!kept) return 'invalid';
      return result.usage.fallback ? 'fallback' : 'ok';
    case 'refused':
    case 'truncated':
    case 'invalid':
      return result.kind;
    case 'unavailable':
    case 'misconfigured':
      return 'error';
  }
}

function healthOf(result: WritingResult): CallHealth {
  if (result.kind === 'misconfigured') return { kind: 'misconfigured', reason: result.reason };
  if (result.kind === 'unavailable') return { kind: 'unavailable' };
  return { kind: 'answered' };
}

/** The first moment of the next month, UTC: when a spent budget starts again. */
function nextMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/**
 * The writing help, the same for the portal and /draft: one request at a time per person, the budget of the month,
 * the hourly limit of the person (counted on ai_calls), the call, the answer checked against the rules of a post, the
 * row of ai_calls (numbers and ids, never text) and the draft, kept 24 hours. Budget and limit are read without a lock,
 * as for the translations: calls of different people in flight can take the month past the budget.
 */
export class WritingService {
  private readonly d: WritingDeps;
  private readonly stopwatch: () => number;
  private readonly alerts: AiAlerts;
  private readonly running = new Set<IdentityId>();

  constructor(d: WritingDeps) {
    this.d = d;
    this.stopwatch = d.stopwatch ?? (() => performance.now());
    this.alerts = new AiAlerts({
      feature: FEATURE,
      ledger: d.ledger,
      audit: d.audit,
      texts: {
        budgetWarning: s.budgetWarning,
        budgetReached: s.budgetReached,
        misconfigured: s.misconfigured,
        outage: s.outage,
      },
    });
  }

  async write(req: WriteRequest): Promise<WriteOutcome> {
    if (this.running.has(req.identityId)) return { kind: 'busy' };
    this.running.add(req.identityId);
    try {
      return await this.run(req);
    } finally {
      this.running.delete(req.identityId);
    }
  }

  private async run(req: WriteRequest): Promise<WriteOutcome> {
    const { ledger, logger } = this.d;
    const now = this.d.clock();
    const settings = await this.d.settings();
    if (!(await this.alerts.withinBudget(settings.monthlyBudgetUsd, now))) {
      await this.log(req, settings, now, 'budget');
      return { kind: 'budget', until: nextMonth(now) };
    }
    const recent = await ledger.recentCalls(FEATURE, req.identityId, new Date(now.getTime() - HOUR_MS));
    if (recent.count >= settings.userLimitPerHour) {
      await this.log(req, settings, now, 'rate_limited');
      const ends = (recent.oldest?.getTime() ?? now.getTime()) + HOUR_MS;
      return { kind: 'limited', retryAfterSeconds: Math.max(1, Math.ceil((ends - now.getTime()) / 1000)) };
    }
    const credits = this.d.credits ?? null;
    if (credits === null) return this.generate(req, settings, now);
    const action: CreditAction = req.input.images.length > 0 ? 'writing_screenshot' : 'writing';
    if (!(await credits.reserve(action))) {
      logger.info({ reason: 'no_credits', origin: req.origin }, 'writing: no credits for a draft');
      return { kind: 'no_credits' };
    }
    // Held until the draft is saved; every other way out, a thrown error included, gives the credits back.
    let held = true;
    try {
      const out = await this.generate(req, settings, now);
      if (out.kind === 'written') {
        try {
          await credits.commit(action, now);
          held = false;
        } catch (err) {
          logger.warn({ err, action }, 'writing: could not record the credits spent');
        }
      }
      return out;
    } finally {
      if (held)
        await credits
          .release(action)
          .catch((err: unknown) => logger.warn({ err, action }, 'writing: could not release the credits'));
    }
  }

  /** From the call of the model to the saved draft. */
  private async generate(req: WriteRequest, settings: AiFeatureSettings, now: Date): Promise<WriteOutcome> {
    const { ledger, writer, drafts, logger } = this.d;
    const started = this.stopwatch();
    const result = await writer.write(req.input, { model: settings.model, effort: settings.effort });
    const durationMs = Math.round(this.stopwatch() - started);
    const { input } = req;
    const checked =
      result.kind === 'written'
        ? checkAnswer(result.answer, {
            tags: input.kind === 'create' ? input.tags : [],
            title: input.kind === 'create' ? input.title : null,
          })
        : null;
    const id = randomUUID();
    const call = { id: null as number | null };
    // The model answered or failed: whatever fails from here on, the person still gets the outcome.
    await this.afterCall('cost', result, async () => {
      const recorded = await ledger.record({
        at: now,
        feature: FEATURE,
        model: settings.model,
        effort: settings.effort,
        identityId: req.identityId,
        outcome: callOutcome(result, checked !== null),
        usage: 'usage' in result ? result.usage : null,
        durationMs,
        details: {
          ...this.details(req),
          questions: checked?.questions.length ?? 0,
          draft: checked ? id : null,
        },
      });
      call.id = recorded.callId;
      await this.alerts.spent(recorded.month, settings.monthlyBudgetUsd, now);
    });
    await this.afterCall('alerts', result, () => this.alerts.watch(healthOf(result), now));
    if (result.kind === 'refused') return { kind: 'refused' };
    if (result.kind === 'unavailable' || result.kind === 'misconfigured') return { kind: 'unavailable' };
    if (!checked) {
      logger.info({ result: result.kind, origin: req.origin }, 'writing: no draft from the answer');
      return { kind: 'invalid' };
    }
    let row: DraftRow;
    try {
      row = await drafts.create({
        id,
        identityId: req.identityId,
        kind: checked.kind,
        origin: req.origin,
        forumId: req.forumId,
        postId: req.postId,
        payload: {
          language: req.language,
          title: checked.kind === 'create' ? checked.title : null,
          tagIds: checked.kind === 'create' ? checked.tagIds : [],
          messages: checked.messages,
          changes: checked.kind === 'update' ? checked.changes : [],
          questions: checked.questions,
          current: req.current,
        },
        callId: call.id,
        createdAt: now,
      });
    } catch (err) {
      // Never the error itself: it can carry the query, which holds the text of the draft.
      logger.warn(
        { errName: err instanceof Error ? err.name : typeof err, draft: id, origin: req.origin },
        'writing: could not save the draft',
      );
      return { kind: 'unavailable' };
    }
    const usage = 'usage' in result ? result.usage : undefined;
    logger.info(
      {
        draft: id,
        origin: req.origin,
        kind: checked.kind,
        messages: checked.messages.length,
        questions: checked.questions.length,
        inputTokens: usage?.inputTokens,
        outputTokens: usage?.outputTokens,
        durationMs,
      },
      'writing: draft written',
    );
    return { kind: 'written', draft: draftOf(row) };
  }

  /** A draft for the person who asked for it; 'expired' when it is gone or past its time, null for someone else's. */
  async draft(identityId: IdentityId, id: string): Promise<WritingDraft | 'expired' | null> {
    const row = await this.d.drafts.get(id);
    if (!row) return 'expired';
    if (row.identityId !== identityId) return null;
    if (row.expiresAt.getTime() <= this.d.clock().getTime()) return 'expired';
    return draftOf(row);
  }

  /** A post was made or saved from a draft of the person: the draft and its call say so. Never throws. */
  async published(identityId: IdentityId, draftId: string, postId: string): Promise<void> {
    try {
      const row = await this.d.drafts.get(draftId);
      if (!row || row.identityId !== identityId) return;
      await this.d.drafts.markPublished(row.id, postId);
      if (row.callId !== null) await this.d.ledger.markPublished(row.callId);
    } catch (err) {
      this.d.logger.warn({ err, draft: draftId }, 'writing: could not mark a draft published');
    }
  }

  /** The hourly job. */
  async purge(now: Date): Promise<void> {
    const gone = await this.d.drafts.purge(now);
    if (gone > 0) this.d.logger.info({ gone }, 'writing drafts purged');
  }

  /** Delete my data and /unregister. */
  async eraseUser(identityId: IdentityId): Promise<void> {
    await this.d.drafts.eraseUser(identityId);
  }

  private details(req: WriteRequest): AiCallDetails {
    return { origin: req.origin, kind: req.input.kind, screenshots: req.input.images.length };
  }

  /** The row of a request that never reached the model (the budget, the hourly limit): best effort. */
  private async log(
    req: WriteRequest,
    settings: AiFeatureSettings,
    at: Date,
    outcome: AiOutcome,
  ): Promise<void> {
    try {
      await this.d.ledger.record({
        at,
        feature: FEATURE,
        model: settings.model,
        effort: settings.effort,
        identityId: req.identityId,
        outcome,
        usage: null,
        durationMs: null,
        details: { ...this.details(req), questions: 0, draft: null },
      });
    } catch (err) {
      this.d.logger.warn({ err, outcome }, 'could not save the AI call');
    }
  }

  /** A step after the model answered: when it fails, a warning with the tokens of the call, which may be paid. */
  private async afterCall(
    step: 'cost' | 'alerts',
    result: WritingResult,
    fn: () => Promise<void>,
  ): Promise<void> {
    try {
      await fn();
    } catch (err) {
      const usage = 'usage' in result ? result.usage : undefined;
      this.d.logger.warn(
        {
          err,
          step,
          result: result.kind,
          inputTokens: usage?.inputTokens,
          outputTokens: usage?.outputTokens,
        },
        usage ? 'could not save after a paid model call' : 'could not save after a model call',
      );
    }
  }
}
