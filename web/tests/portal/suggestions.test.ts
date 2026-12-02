import { describe, expect, it } from 'vitest';
import type { PortalSuggestionSummary } from '@api/portal';
import { en } from '@portal/i18n/en';
import {
  optimisticVote,
  suggestionStatusKey,
  suggestionStatusTone,
  suggestionsPath,
  voteAfter,
  withVote,
} from '@portal/lib/suggestions';

const s: PortalSuggestionSummary = {
  id: '1',
  title: 'T',
  status: 'open',
  allianceTag: null,
  up: 3,
  down: 1,
  myVote: 1,
  createdAt: '2026-11-30T10:00:00.000Z',
};

describe('voteAfter', () => {
  it('takes the vote away on the same button, changes it on the other', () => {
    expect(voteAfter(1, 1)).toBeNull();
    expect(voteAfter(null, -1)).toBe(-1);
    expect(voteAfter(1, -1)).toBe(-1);
  });
});

describe('optimisticVote', () => {
  it('moves the counts as the server will', () => {
    expect(optimisticVote(s, -1)).toMatchObject({ up: 2, down: 2, myVote: -1 });
    expect(optimisticVote(s, null)).toMatchObject({ up: 2, down: 1, myVote: null });
    expect(optimisticVote({ ...s, myVote: null }, 1)).toMatchObject({ up: 4, down: 1, myVote: 1 });
  });
});

describe('suggestionsPath', () => {
  it('writes only the filters that are set', () => {
    expect(suggestionsPath({ status: 'open', alliance: null }, '12')).toBe(
      '/api/portal/suggestions?status=open&before=12',
    );
    expect(suggestionsPath({ status: null, alliance: '3' }, null)).toBe('/api/portal/suggestions?alliance=3');
    expect(suggestionsPath({ status: null, alliance: null }, null)).toBe('/api/portal/suggestions');
  });
});

describe('withVote', () => {
  it('replaces the counts and the vote with the ones of the server', () => {
    expect(withVote(s, { up: 9, down: 8, myVote: null })).toEqual({ ...s, up: 9, down: 8, myVote: null });
  });
});

describe('suggestionStatusKey', () => {
  it('has a text for every status', () => {
    for (const status of ['open', 'under_review', 'accepted', 'rejected', 'done'] as const)
      expect(en).toHaveProperty(suggestionStatusKey(status));
  });
});

describe('suggestionStatusTone', () => {
  it('has a tone for every status', () => {
    expect(
      (['open', 'under_review', 'accepted', 'rejected', 'done'] as const).map(suggestionStatusTone),
    ).toEqual(['info', 'warning', 'success', 'danger', 'neutral']);
  });
});
