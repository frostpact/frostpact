import { describe, expect, it } from 'vitest';
import { testIdentity } from '../../helpers/people.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import {
  canTakePart,
  isClosed,
  nextPostAt,
  nextVote,
  parseDescription,
  parseReason,
  parseTitle,
  retag,
} from '../../../src/modules/suggestions/rules.ts';
import { suggestionsStrings as s } from '../../../src/modules/suggestions/strings.ts';
import { loadTemplate } from '../../../src/modules/structure/template.ts';
import { SUGGESTION_STATUSES, type SuggestionStatus } from '../../../src/modules/suggestions/types.ts';

const actor = (level: Actor['level'], isAdmin = false): Actor => ({
  identityId: testIdentity('u'),
  discordUserId: 'u',
  isAdmin,
  isModerator: false,
  allianceId: level === 0 ? null : 1,
  level,
});

describe('suggestion rules', () => {
  it('lets approved members, Moderators and Admins post and vote', () => {
    expect(canTakePart(actor(1))).toBe(true);
    expect(canTakePart(actor(5))).toBe(true);
    expect(canTakePart(actor(0, true))).toBe(true);
    expect(canTakePart({ ...actor(0), isModerator: true })).toBe(true);
    expect(canTakePart(actor(0))).toBe(false);
  });

  it('has a forum tag in the template for every status, with the same name', () => {
    const forum = loadTemplate('config')
      .categories.flatMap((c) => c.channels)
      .find((c) => c.key === 'suggestions');
    expect(forum?.tags).toEqual(SUGGESTION_STATUSES.map((status) => s.statusLabel[status]));
  });

  it('closes a suggestion on Rejected and Done only', () => {
    expect(SUGGESTION_STATUSES.filter(isClosed)).toEqual(['rejected', 'done']);
  });

  it('allows one suggestion every 10 minutes', () => {
    const last = new Date('2026-12-01T10:00:00Z');
    expect(nextPostAt(null, last)).toBeNull();
    expect(nextPostAt(last, new Date('2026-12-01T10:09:59Z'))).toEqual(new Date('2026-12-01T10:10:00Z'));
    expect(nextPostAt(last, new Date('2026-12-01T10:10:00Z'))).toBeNull();
  });

  it('changes a vote with the other button and removes it with the same one', () => {
    expect(nextVote(null, 1)).toBe(1);
    expect(nextVote(1, -1)).toBe(-1);
    expect(nextVote(-1, -1)).toBeNull();
  });

  it('swaps only the status tag of a post', () => {
    const ids = new Map<SuggestionStatus, string>([
      ['open', 't-open'],
      ['under_review', 't-review'],
      ['rejected', 't-rejected'],
    ]);
    expect(retag(['t-open', 't-elm'], ids, 'under_review')).toEqual(['t-review', 't-elm']);
    expect(retag(['t-elm', 't-review', 't-hand'], ids, 'rejected')).toEqual([
      't-rejected',
      't-elm',
      't-hand',
    ]);
    expect(retag(['t-open', 't-elm'], ids, 'done')).toEqual(['t-elm']);
  });

  it('checks the texts of the forms', () => {
    expect(parseTitle('  More bear traps ')).toBe('More bear traps');
    expect(() => parseTitle(' ')).toThrow(s.invalidTitle);
    expect(() => parseTitle('x'.repeat(101))).toThrow(s.invalidTitle);
    expect(() => parseDescription('x'.repeat(2001))).toThrow(s.invalidDescription);
    expect(parseDescription('x'.repeat(2000))).toHaveLength(2000);
    expect(parseReason('  ')).toBeNull();
    expect(parseReason(' Too costly ')).toBe('Too costly');
    expect(() => parseReason('x'.repeat(501))).toThrow(s.invalidReason);
  });
});
