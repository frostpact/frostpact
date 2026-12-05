import { eq } from 'drizzle-orm';
import type { AuditLog } from '../audit.ts';
import type { Db } from '../db/client.ts';
import { AI_FEATURES, aiSettings } from '../db/schema.ts';
import { UserFacingError } from '../errors.ts';
import type { IdentityId } from '../identity/types.ts';
import type { Logger } from '../logger.ts';
import type { Actor } from '../permissions.ts';
import { coreStrings } from '../strings.ts';
import { AI_MODELS, modelOf, type AiModel, type AiModelId, type Effort } from './models.ts';

export type AiFeature = (typeof AI_FEATURES)[number];

/** The values of a feature from the environment: the starting point, which a value saved in the panel replaces. */
export interface AiFeatureDefaults {
  model: AiModelId;
  effort: Effort;
  /** The efforts the feature accepts (of the models that have them); absent: every effort of the model. */
  efforts?: readonly Effort[];
  monthlyBudgetUsd: number;
  userLimitPerHour: number;
  /** The tokens of a typical request: the estimate of the panel when the month has no calls. */
  typicalTokens: { input: number; output: number };
}

/** What a feature uses now. */
export interface AiFeatureSettings {
  feature: AiFeature;
  model: AiModelId;
  effort: Effort;
  monthlyBudgetUsd: number;
  userLimitPerHour: number;
}

/** A row of ai_settings: a null field is the value of the environment. */
export interface SavedAiSettings {
  model: string | null;
  effort: string | null;
  monthlyBudgetUsd: number | null;
  userLimitPerHour: number | null;
  updatedBy: IdentityId | null;
  updatedAt: Date;
}

/** A save from the panel: every field, null for the value of the environment. */
export interface AiSettingsChange {
  model: AiModelId | null;
  effort: Effort | null;
  monthlyBudgetUsd: number | null;
  userLimitPerHour: number | null;
}

/** The settings are read again after this long: a save in another process counts within it. */
export const AI_SETTINGS_CACHE_MS = 30_000;

export const aiSettingsStrings = {
  effortRefused: (model: string, effort: string) => `${model} does not accept the effort ${effort}.`,
  modelRefused: (model: string) => `${model} is not a model the bot offers.`,
} as const;

const shown = (saved: string | number | null, env: string | number) =>
  saved === null ? `environment (${env})` : String(saved);

/** The fields a save changes, as "before → after"; a value of the environment is "environment (value)". */
export function describeChanges(
  env: AiFeatureDefaults,
  before: SavedAiSettings | null,
  after: AiSettingsChange,
): Record<string, string> {
  const fields = [
    ['model', before?.model ?? null, after.model, env.model],
    ['effort', before?.effort ?? null, after.effort, env.effort],
    ['monthlyBudgetUsd', before?.monthlyBudgetUsd ?? null, after.monthlyBudgetUsd, env.monthlyBudgetUsd],
    ['userLimitPerHour', before?.userLimitPerHour ?? null, after.userLimitPerHour, env.userLimitPerHour],
  ] as const;
  const changes: Record<string, string> = {};
  for (const [key, was, now, value] of fields) {
    if (was !== now) changes[key] = `${shown(was, value)} → ${shown(now, value)}`;
  }
  return changes;
}

/**
 * The settings of the AI features: the modules register the values of their environment, the panel saves values that
 * win field by field (ai_settings), and every request reads them through a cache of AI_SETTINGS_CACHE_MS.
 */
export class AiSettings {
  private readonly db: Db;
  private readonly audit: AuditLog;
  private readonly logger: Logger;
  private readonly now: () => Date;
  private readonly models: readonly AiModel[];
  private readonly cacheMs: number;
  private readonly defaults = new Map<AiFeature, AiFeatureDefaults>();
  private readonly cache = new Map<AiFeature, { at: number; value: AiFeatureSettings }>();

  constructor(deps: {
    db: Db;
    audit: AuditLog;
    logger: Logger;
    now: () => Date;
    /** Tests only: another list of models. */
    models?: readonly AiModel[];
    cacheMs?: number;
  }) {
    this.db = deps.db;
    this.audit = deps.audit;
    this.logger = deps.logger;
    this.now = deps.now;
    this.models = deps.models ?? AI_MODELS;
    this.cacheMs = deps.cacheMs ?? AI_SETTINGS_CACHE_MS;
  }

  /** A module with an AI feature registers the values of its environment once, at startup. */
  register(feature: AiFeature, defaults: AiFeatureDefaults): void {
    if (this.defaults.has(feature)) throw new Error(`Duplicate AI feature: ${feature}`);
    this.defaults.set(feature, defaults);
  }

  /** The features turned on, in the order of AI_FEATURES. */
  features(): AiFeature[] {
    return AI_FEATURES.filter((f) => this.defaults.has(f));
  }

  /** The efforts the feature accepts with a model: the ones the model has, narrowed to the list of the feature. */
  effortsOf(feature: AiFeature, model: AiModel): Effort[] {
    const { efforts } = this.defaultsOf(feature);
    return model.efforts.filter((e) => efforts === undefined || efforts.includes(e));
  }

  defaultsOf(feature: AiFeature): AiFeatureDefaults {
    const defaults = this.defaults.get(feature);
    if (!defaults) throw new Error(`AI feature ${feature} is not registered`);
    return defaults;
  }

  /** The settings of a feature for a request. */
  async get(feature: AiFeature): Promise<AiFeatureSettings> {
    const at = this.now().getTime();
    const hit = this.cache.get(feature);
    if (hit && at - hit.at < this.cacheMs) return hit.value;
    const value = this.resolve(feature, await this.saved(feature));
    this.cache.set(feature, { at, value });
    return value;
  }

  async saved(feature: AiFeature): Promise<SavedAiSettings | null> {
    const [row] = await this.db.select().from(aiSettings).where(eq(aiSettings.feature, feature));
    if (!row) return null;
    return {
      model: row.model,
      effort: row.effort,
      monthlyBudgetUsd: row.monthlyBudgetUsd,
      userLimitPerHour: row.userLimitPerHour,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * Each setting: the saved value when this version can use it, else the environment's. A saved model this version no
   * longer lists is logged; an effort the model or the feature does not accept falls back to the environment's, then to the model's.
   */
  resolve(feature: AiFeature, saved: SavedAiSettings | null): AiFeatureSettings {
    const env = this.defaultsOf(feature);
    const savedModel = saved?.model == null ? null : modelOf(saved.model, this.models);
    if (saved?.model != null && savedModel === null) {
      this.logger.warn({ feature, model: saved.model }, 'saved AI model unknown, using the environment');
    }
    const model = savedModel ?? modelOf(env.model, this.models);
    if (!model) throw new Error(`AI model ${env.model} of ${feature} is not in the list`);
    const effort =
      [saved?.effort ?? null, env.effort].find(
        (e): e is Effort => e !== null && (this.effortsOf(feature, model) as string[]).includes(e),
      ) ?? model.defaultEffort;
    return {
      feature,
      model: model.id,
      effort,
      monthlyBudgetUsd: saved?.monthlyBudgetUsd ?? env.monthlyBudgetUsd,
      userLimitPerHour: saved?.userLimitPerHour ?? env.userLimitPerHour,
    };
  }

  /** A save from the panel (Admins only), with an audit row of what changed; the cache of the feature goes at once. */
  async update(actor: Actor, feature: AiFeature, change: AiSettingsChange): Promise<void> {
    if (!actor.isAdmin) throw new UserFacingError(coreStrings.noPermission);
    const env = this.defaultsOf(feature);
    const modelId = change.model ?? env.model;
    const model = modelOf(modelId, this.models);
    if (!model) throw new UserFacingError(aiSettingsStrings.modelRefused(modelId));
    const effort = change.effort ?? env.effort;
    if (!this.effortsOf(feature, model).includes(effort))
      throw new UserFacingError(aiSettingsStrings.effortRefused(model.name, effort));
    const changes = describeChanges(env, await this.saved(feature), change);
    if (Object.keys(changes).length === 0) return;
    const values = { ...change, updatedBy: actor.identityId, updatedAt: this.now() };
    await this.db
      .insert(aiSettings)
      .values({ feature, ...values })
      .onConflictDoUpdate({ target: aiSettings.feature, set: values });
    this.cache.delete(feature);
    await this.audit.record({
      actorId: actor.identityId,
      action: 'ai.settings.update',
      target: feature,
      details: changes,
    });
  }
}
