import type { AiModelId, Effort, TokenUsage } from '../core/ai/models.ts';

export type { GlossaryTerm } from './translation.ts';

/** A tag of the forum the author may choose. */
export interface WritingTag {
  id: string;
  name: string;
}

export type WritingImageType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

/** A screenshot for the model: its bytes, sent as base64. */
export interface WritingImage {
  mediaType: WritingImageType;
  data: Uint8Array;
}

/** A new post: the notes, the screenshots, the language and the tags of the forum, the title the author chose. */
export interface CreateRequest {
  kind: 'create';
  /** The English name of the language of the draft, e.g. "Italian". */
  language: string;
  title: string | null;
  tags: WritingTag[];
  tagRequired: boolean;
  notes: string;
  images: WritingImage[];
}

/** An update: the messages of the post as they are, the notes, the screenshots. */
export interface UpdateRequest {
  kind: 'update';
  language: string;
  post: string[];
  notes: string;
  images: WritingImage[];
}

export type WritingRequest = CreateRequest | UpdateRequest;
export type WritingKind = WritingRequest['kind'];

export interface CreateAnswer {
  kind: 'create';
  title: string;
  tagIds: string[];
  messages: string[];
  questions: string[];
}

export interface UpdateAnswer {
  kind: 'update';
  messages: string[];
  changes: string[];
  questions: string[];
}

export type WritingAnswer = CreateAnswer | UpdateAnswer;

/** The model and the effort of one draft: Settings → AI of the panel, else WRITING_MODEL and WRITING_EFFORT. */
export interface WritingCall {
  model: AiModelId;
  effort: Effort;
}

/** The outcome of one request. Every answer of the model carries its usage, a refusal too. */
export type WritingResult =
  | { kind: 'written'; answer: WritingAnswer; usage: TokenUsage }
  | { kind: 'refused'; category: string | null; usage: TokenUsage }
  | { kind: 'truncated'; usage: TokenUsage }
  | { kind: 'invalid'; detail: string; usage: TokenUsage }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'misconfigured'; reason: string };

/** Writes one draft (`adapters/claudeWriter.ts`). */
export interface Writer {
  /** Never throws: every failure is a result. */
  write(req: WritingRequest, call: WritingCall): Promise<WritingResult>;
}
