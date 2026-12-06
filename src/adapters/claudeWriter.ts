import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk';
import type { AiModelId } from '../core/ai/models.ts';
import type { Logger } from '../core/logger.ts';
import { failure, sdkLogger, sendToClaude, usageOf, type ClaudeMessage } from './claude.ts';
import type {
  GlossaryTerm,
  Writer,
  WritingCall,
  WritingKind,
  WritingRequest,
  WritingResult,
} from './writing.ts';
import { CREATE_FORMAT, parseAnswer, systemPrompt, UPDATE_FORMAT, userContent } from './writingPrompt.ts';

/**
 * Room for the longest draft: 10 messages of 1,900 characters (about 5,000 tokens in English, more in Chinese or
 * Russian), the JSON around them and the adaptive thinking, which counts towards max_tokens. A cap, not a cost.
 */
export const WRITING_MAX_TOKENS = 16_000;
/**
 * Per attempt, until the headers of the answer arrive (the SDK does not cover the reading of the body). A long draft
 * takes longer than a translation: measured up to 19.5 s for about 2,300 tokens out, with Sonnet 5.5 at effort high.
 */
export const WRITING_TIMEOUT_MS = 75_000;
/** The whole request, retries and reading included, as for a translation: the portal and /draft wait this long. */
export const WRITING_DEADLINE_MS = 75_000;

/** Reads an answer: the stop reason first, then the text blocks (thinking and fallback blocks may come first). */
export function readWriting(message: ClaudeMessage, kind: WritingKind, requested: AiModelId): WritingResult {
  const usage = usageOf(message, requested);
  if (message.stop_reason === 'refusal') {
    return { kind: 'refused', category: message.stop_details?.category ?? null, usage };
  }
  if (message.stop_reason === 'max_tokens') return { kind: 'truncated', usage };
  if (message.stop_reason !== 'end_turn') {
    return { kind: 'invalid', detail: `stop reason ${message.stop_reason}`, usage };
  }
  const text = message.content
    .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('');
  const parsed = parseAnswer(kind, text);
  return parsed.ok
    ? { kind: 'written', answer: parsed.answer, usage }
    : { kind: 'invalid', detail: parsed.detail, usage };
}

export interface ClaudeWriterOptions {
  apiKey: string;
  glossary: readonly GlossaryTerm[];
  logger: Logger;
  /** Tests only: the HTTP layer under the real SDK, so nothing reaches the network. */
  fetch?: ClientOptions['fetch'];
  maxRetries?: number;
  timeoutMs?: number;
  deadlineMs?: number;
}

/** The drafts through the official SDK, on the model and with the effort of each call. */
export class ClaudeWriter implements Writer {
  private readonly client: Anthropic;
  private readonly system: string;
  private readonly deadlineMs: number;

  constructor(opts: ClaudeWriterOptions) {
    this.client = new Anthropic({
      apiKey: opts.apiKey,
      maxRetries: opts.maxRetries ?? 1,
      timeout: opts.timeoutMs ?? WRITING_TIMEOUT_MS,
      logLevel: 'warn',
      logger: sdkLogger(opts.logger),
      ...(opts.fetch && { fetch: opts.fetch }),
    });
    this.system = systemPrompt(opts.glossary);
    this.deadlineMs = opts.deadlineMs ?? WRITING_DEADLINE_MS;
  }

  async write(req: WritingRequest, call: WritingCall): Promise<WritingResult> {
    try {
      const message = await sendToClaude(
        this.client,
        {
          model: call.model,
          effort: call.effort,
          maxTokens: WRITING_MAX_TOKENS,
          system: this.system,
          cacheSystem: true,
          messages: [{ role: 'user', content: userContent(req) }],
          format: req.kind === 'create' ? CREATE_FORMAT : UPDATE_FORMAT,
        },
        AbortSignal.timeout(this.deadlineMs),
      );
      // Inside the try: an answer that is not a message (no usage, no content) makes it throw.
      return readWriting(message, req.kind, call.model);
    } catch (err) {
      return failure(err);
    }
  }
}
