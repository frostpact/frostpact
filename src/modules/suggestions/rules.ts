import { ERROR_KEYS, type ErrorKey } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { Actor } from '../../core/permissions.ts';
import { suggestionsStrings as s } from './strings.ts';
import type { SuggestionStatus, VoteValue } from './types.ts';

export const TITLE_MAX = 100;
export const DESCRIPTION_MAX = 2000;
export const REASON_MAX = 500;
/** One suggestion every 10 minutes per author. */
export const POST_INTERVAL_MS = 10 * 60_000;

/** Who sees #suggestions posts and votes: approved members, Moderators and Admins. */
export function canTakePart(actor: Actor): boolean {
  return actor.isAdmin || actor.isModerator || actor.level >= 1;
}

/** Rejected and Done close a suggestion: its post is locked and votes are refused. */
export function isClosed(status: SuggestionStatus): boolean {
  return status === 'rejected' || status === 'done';
}

/** When the author may post again, counted from their latest suggestion; null when they may post now. */
export function nextPostAt(lastCreatedAt: Date | null, now: Date): Date | null {
  if (lastCreatedAt === null) return null;
  const next = new Date(lastCreatedAt.getTime() + POST_INTERVAL_MS);
  return next > now ? next : null;
}

/** The vote after a click: the other button changes it, the same button again removes it. */
export function nextVote(current: VoteValue | null, clicked: VoteValue): VoteValue | null {
  return current === clicked ? null : clicked;
}

/** The tags of a post with the tag of `status` instead of the current status tag; the other tags stay. */
export function retag(
  applied: readonly string[],
  statusTagIds: ReadonlyMap<SuggestionStatus, string>,
  status: SuggestionStatus,
): string[] {
  const statusIds = new Set(statusTagIds.values());
  const next = statusTagIds.get(status);
  return [...(next === undefined ? [] : [next]), ...applied.filter((id) => !statusIds.has(id))];
}

function text(input: string, max: number, error: string, key: ErrorKey): string {
  const value = input.trim();
  if (value.length < 1 || value.length > max) throw new UserFacingError(error, { key });
  return value;
}

export function parseTitle(input: string): string {
  return text(input, TITLE_MAX, s.invalidTitle, ERROR_KEYS.suggestionTitle);
}

export function parseDescription(input: string): string {
  return text(input, DESCRIPTION_MAX, s.invalidDescription, ERROR_KEYS.suggestionDescription);
}

/** Optional: empty is no reason. */
export function parseReason(input: string): string | null {
  const value = input.trim();
  if (value.length > REASON_MAX)
    throw new UserFacingError(s.invalidReason, { key: ERROR_KEYS.suggestionReason });
  return value === '' ? null : value;
}
