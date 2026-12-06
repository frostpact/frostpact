/**
 * The models the panel offers for the AI features, with their prices and effort levels. Source: the claude-api
 * reference (models table and migration guides), read on 2026-12-04. Prices are US dollars per million tokens for
 * prompts up to 100K tokens (Claude Haiku 5.5 costs $0.50 / $2.50 above; no request of the bot comes near); a cache
 * write is the 5-minute one.
 */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export const AI_MODEL_IDS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] as const;
export type AiModelId = (typeof AI_MODEL_IDS)[number];

export interface TokenPrices {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface AiModel {
  id: AiModelId;
  name: string;
  prices: TokenPrices;
  efforts: readonly Effort[];
  /** What the API uses when a request sends no effort. */
  defaultEffort: Effort;
  /**
   * Accepts `fallbacks: "default"` (beta server-side-fallback-2026-07-01): a refusal of a classifier runs again on the
   * model Anthropic recommends for its category. Claude Haiku 5.5 has no server-side fallback.
   */
  serverFallback: boolean;
}

export const AI_MODELS: readonly AiModel[] = [
  {
    id: 'claude-haiku-5-5',
    name: 'Claude Haiku 5.5',
    prices: { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
    efforts: EFFORTS,
    defaultEffort: 'medium',
    serverFallback: false,
  },
  {
    id: 'claude-sonnet-5-5',
    name: 'Claude Sonnet 5.5',
    prices: { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
    efforts: EFFORTS,
    defaultEffort: 'high',
    serverFallback: true,
  },
  {
    id: 'claude-opus-5-5',
    name: 'Claude Opus 5.5',
    prices: { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
    efforts: EFFORTS,
    defaultEffort: 'medium',
    serverFallback: true,
  },
];

/**
 * The models a server-side fallback may answer with: never offered in the panel, priced only for the cost of the calls
 * they serve. Same source and units as AI_MODELS.
 */
export const FALLBACK_PRICES: Readonly<Record<string, TokenPrices>> = {
  'claude-sonnet-5': { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
};

/** The translations without TRANSLATE_MODEL and TRANSLATE_EFFORT. */
export const DEFAULT_TRANSLATE_MODEL: AiModelId = 'claude-haiku-5-5';
/**
 * The efforts a translation accepts. Measured on 2026-12-05 with a 2,930-character message translated to Russian (one
 * attempt, no timeout): Haiku 5.5 low 7.2 s, Sonnet 5.5 high 8.5 s, Opus 5.5 high 11.4 s, Opus 5.5 xhigh 25.8 s; at
 * max both Sonnet 5.5 (54.9 s) and Opus 5.5 (67.2 s) used all 8,192 tokens and were cut. The request times out after
 * 30 s per attempt, so xhigh is near the limit and max fails.
 */
export const TRANSLATE_EFFORTS = ['low', 'medium', 'high'] as const satisfies readonly Effort[];
export const DEFAULT_TRANSLATE_EFFORT: (typeof TRANSLATE_EFFORTS)[number] = 'low';

/** The model of the writing help until an Admin picks another one: the best of a measured comparison of the three. */
export const DEFAULT_WRITING_MODEL: AiModelId = 'claude-sonnet-5-5';
/** The efforts of a draft: xhigh and max were not measured within the 75 seconds of a request. */
export const WRITING_EFFORTS = ['low', 'medium', 'high'] as const satisfies readonly Effort[];
export const DEFAULT_WRITING_EFFORT: (typeof WRITING_EFFORTS)[number] = 'high';

export function isModelId(id: string): id is AiModelId {
  return (AI_MODEL_IDS as readonly string[]).includes(id);
}

export function isEffort(value: string): value is Effort {
  return (EFFORTS as readonly string[]).includes(value);
}

export function modelOf(id: string, models: readonly AiModel[] = AI_MODELS): AiModel | null {
  return models.find((m) => m.id === id) ?? null;
}

/** A model of the list by its id: the type guarantees it is there. */
export function modelInfo(id: AiModelId): AiModel {
  const model = modelOf(id);
  if (!model) throw new Error(`Unknown AI model ${id}`);
  return model;
}

export function acceptsEffort(model: AiModel, effort: string): effort is Effort {
  return (model.efforts as readonly string[]).includes(effort);
}

/** The prices of a model of the list or of a fallback model; null for a model this version does not know. */
export function pricesOf(id: string): TokenPrices | null {
  return modelOf(id)?.prices ?? FALLBACK_PRICES[id] ?? null;
}

/** The tokens of one attempt, as the API counts them: `input` leaves out what was read from or written to the cache. */
export interface AttemptTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export function attemptUsd(prices: TokenPrices, t: AttemptTokens): number {
  const perMillion =
    t.input * prices.input +
    t.output * prices.output +
    t.cacheWrite * prices.cacheWrite +
    t.cacheRead * prices.cacheRead;
  return perMillion / 1_000_000;
}

/** What one call to the model used and cost, every attempt of a server-side fallback included. */
export interface TokenUsage {
  /** All the input tokens, cached ones included. */
  inputTokens: number;
  outputTokens: number;
  /** Of inputTokens: read from the prompt cache, and written to it. */
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  /** The model that answered (the `model` of the response): another one after a server-side fallback. */
  servedModel: string;
  /** A fallback model ran (a `fallback_message` in `usage.iterations`). */
  fallback: boolean;
}
