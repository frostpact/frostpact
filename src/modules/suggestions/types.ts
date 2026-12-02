import type { IdentityId } from '../../core/identity/types.ts';

export const SUGGESTION_STATUSES = ['open', 'under_review', 'accepted', 'rejected', 'done'] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

export function isSuggestionStatus(v: string): v is SuggestionStatus {
  return (SUGGESTION_STATUSES as readonly string[]).includes(v);
}

export type VoteValue = 1 | -1;

export interface VoteCounts {
  up: number;
  down: number;
}

export interface SuggestionRow {
  id: number;
  allianceId: number | null;
  authorId: IdentityId;
  anonymous: boolean;
  title: string;
  body: string;
  /** The name shown as "by …"; null when anonymous. */
  authorName: string | null;
  status: SuggestionStatus;
  statusReason: string | null;
  threadId: string;
  createdAt: Date;
}

export interface NewSuggestion {
  allianceId: number | null;
  authorId: IdentityId;
  anonymous: boolean;
  title: string;
  body: string;
  authorName: string | null;
  now: Date;
}

/** The New suggestion form as typed, before validation. */
export interface SuggestionInput {
  title: string;
  description: string;
  anonymous: boolean;
}
