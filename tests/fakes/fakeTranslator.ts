import type {
  TokenUsage,
  TranslationCall,
  TranslationRequest,
  TranslationResult,
  Translator,
} from '../../src/adapters/translation.ts';

/** What a short translation costs in the tests, answered by the model asked for (Haiku 5.5 unless said). */
export const usage = (costUsd = 0.0002, servedModel = 'claude-haiku-5-5'): TokenUsage => ({
  inputTokens: 900,
  outputTokens: 100,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd,
  servedModel,
  fallback: false,
});

export const translated = (
  text: string,
  sourceLanguage = 'Spanish',
  costUsd?: number,
): TranslationResult => ({
  kind: 'translated',
  text,
  sourceLanguage,
  usage: usage(costUsd),
});

/** Answers "[Language] text" unless a test queues other results; keeps every request and its model and effort. */
export class FakeTranslator implements Translator {
  readonly requests: TranslationRequest[] = [];
  readonly calls: TranslationCall[] = [];
  /** The next results, in order; when empty, the default translation. */
  readonly queue: TranslationResult[] = [];

  async translate(req: TranslationRequest, call: TranslationCall): Promise<TranslationResult> {
    this.requests.push({ ...req });
    this.calls.push({ ...call });
    return this.queue.shift() ?? translated(`[${req.targetLanguage}] ${req.text}`);
  }
}
