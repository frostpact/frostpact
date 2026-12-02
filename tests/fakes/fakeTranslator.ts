import type {
  TokenUsage,
  TranslationRequest,
  TranslationResult,
  Translator,
} from '../../src/adapters/translation.ts';

/** What a short translation costs in the tests. */
export const usage = (costUsd = 0.0002): TokenUsage => ({ inputTokens: 900, outputTokens: 100, costUsd });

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

/** Answers "[Language] text" unless a test queues other results; keeps every request. */
export class FakeTranslator implements Translator {
  readonly requests: TranslationRequest[] = [];
  /** The next results, in order; when empty, the default translation. */
  readonly queue: TranslationResult[] = [];

  async translate(req: TranslationRequest): Promise<TranslationResult> {
    this.requests.push({ ...req });
    return this.queue.shift() ?? translated(`[${req.targetLanguage}] ${req.text}`);
  }
}
