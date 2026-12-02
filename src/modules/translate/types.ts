import type { IdentityId } from '../../core/identity/types.ts';

/** How a translation was asked: the message menu, a flag reaction, /translate or the chat of the portal. */
export type TranslateMode = 'menu' | 'reaction' | 'command' | 'portal';

/** A Discord message to translate, as the handlers read it. */
export interface SourceMessage {
  id: string;
  channelId: string;
  /** The author of the message, as a person (the handler turns the Discord id into an identity). */
  authorId: IdentityId;
  /** Empty for a message with only embeds or files. */
  content: string;
}

export interface TranslateRequest {
  /** Who asked: the hourly limit is theirs. */
  identityId: IdentityId;
  mode: TranslateMode;
  text: string;
  /** The English name of the language, e.g. "Italian". */
  targetLanguage: string;
  /** A Discord message (menu, reaction): the cache key. /translate has none and is never kept. */
  message?: { id: string; authorId: IdentityId };
}

/** What the user is told. Only `translated` shows a translation. */
export type TranslateOutcome =
  | { kind: 'translated'; text: string; sourceLanguage: string; cached: boolean }
  | { kind: 'nothing' }
  | { kind: 'already'; cached: boolean }
  | { kind: 'refused' }
  | { kind: 'too_long' }
  | { kind: 'failed' }
  | { kind: 'limited' }
  | { kind: 'budget' }
  | { kind: 'unavailable' };

/** A translation kept for a message and a language. */
export interface CachedTranslation {
  sourceLang: string;
  alreadyInTarget: boolean;
  text: string;
}

export interface NewTranslation extends CachedTranslation {
  messageId: string;
  targetLang: string;
  authorId: IdentityId;
  sourceHash: string;
  createdAt: Date;
}

/** The spending of one month (`ai_usage`). */
export interface MonthUsage {
  month: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  warnedAt: Date | null;
  exhaustedAt: Date | null;
}
