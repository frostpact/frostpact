import type { AiModelId, Effort, TokenUsage } from '../core/ai/models.ts';

/** A game word the translation keeps as written, with its meaning for the model (`config/translate.yaml`). */
export interface GlossaryTerm {
  term: string;
  meaning: string | null;
}

export interface TranslationRequest {
  /** The text as written: mentions, emoji and URLs included. */
  text: string;
  /** The English name of the language, e.g. "Italian". */
  targetLanguage: string;
}

export type { TokenUsage } from '../core/ai/models.ts';

/** The model and the effort of one translation: Settings → AI of the panel, else TRANSLATE_MODEL and TRANSLATE_EFFORT. */
export interface TranslationCall {
  model: AiModelId;
  effort: Effort;
}

/** The outcome of one translation. Every answer of the model carries its usage, a refusal too. */
export type TranslationResult =
  /** The translation, and the language the text is written in. */
  | { kind: 'translated'; text: string; sourceLanguage: string; usage: TokenUsage }
  /** The text is already in the target language. */
  | { kind: 'already_in_target'; sourceLanguage: string; usage: TokenUsage }
  /** stop_reason "refusal": the model declined. `category` is informational and may be null. */
  | { kind: 'refused'; category: string | null; usage: TokenUsage }
  /** stop_reason "max_tokens": the answer was cut, so there is no complete translation to show. */
  | { kind: 'truncated'; usage: TokenUsage }
  /** Any other answer that is not a translation (stop reason, shape). */
  | { kind: 'invalid'; detail: string; usage: TokenUsage }
  /** 408, 409, 429 (except the spend limit), 5xx, timeout or network error after the retries of the SDK: try again later. */
  | { kind: 'unavailable'; reason: string }
  /** The spend limit (a 429 the SDK marks as such) and any other 4xx (key, workspace, model, request): an Admin has to look. */
  | { kind: 'misconfigured'; reason: string };

/** Translates one text (`adapters/claude.ts`). */
export interface Translator {
  /** Never throws: every failure is a result. */
  translate(req: TranslationRequest, call: TranslationCall): Promise<TranslationResult>;
}
