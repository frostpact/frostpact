import type { PortalSuggestionStatus, PortalSuggestionSummary, PortalVote, VoteResult } from '@api/portal';
import type { MessageKey } from '@portal/i18n';

export const SUGGESTION_LIMITS = { title: 100, description: 2000, reason: 500 } as const;

export const suggestionStatusKey = (status: PortalSuggestionStatus) =>
  `suggestions.status.${status}` as const satisfies MessageKey;

const STATUS_TONE = {
  open: 'info',
  under_review: 'warning',
  accepted: 'success',
  rejected: 'danger',
  done: 'neutral',
} as const satisfies Record<PortalSuggestionStatus, 'info' | 'warning' | 'success' | 'danger' | 'neutral'>;

/** The tone of the badge of a status. */
export const suggestionStatusTone = (status: PortalSuggestionStatus) => STATUS_TONE[status];

/** The vote after a press: the same button again takes it away, the other one changes it (as the buttons of Discord). */
export function voteAfter(current: PortalVote | null, clicked: PortalVote): PortalVote | null {
  return current === clicked ? null : clicked;
}

export interface SuggestionFilters {
  status: PortalSuggestionStatus | null;
  alliance: string | null;
}

export function suggestionsPath(f: SuggestionFilters, before: string | null): string {
  const q = new URLSearchParams();
  if (f.status !== null) q.set('status', f.status);
  if (f.alliance !== null) q.set('alliance', f.alliance);
  if (before !== null) q.set('before', before);
  const text = q.toString();
  return `/api/portal/suggestions${text === '' ? '' : `?${text}`}`;
}

export function withVote<T extends PortalSuggestionSummary>(s: T, r: VoteResult): T {
  return { ...s, up: r.up, down: r.down, myVote: r.myVote };
}

/** The counts as they will be after the vote, shown at once while the server answers (useVote). */
export function optimisticVote<T extends PortalSuggestionSummary>(s: T, value: PortalVote | null): T {
  const up = s.up - (s.myVote === 1 ? 1 : 0) + (value === 1 ? 1 : 0);
  const down = s.down - (s.myVote === -1 ? 1 : 0) + (value === -1 ? 1 : 0);
  return { ...s, up, down, myVote: value };
}
