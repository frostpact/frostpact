import { describe, expect, it } from 'vitest';
import { suggestedRank } from '../../../src/modules/members/reviewService.ts';

describe('suggestedRank', () => {
  it('preselects the rank in game when the actor may give it, else the lowest they may give', () => {
    expect(suggestedRank(['R1', 'R2', 'R3'], 'R3')).toBe('R3');
    expect(suggestedRank(['R1', 'R2', 'R3'], 'R4')).toBe('R1');
    expect(suggestedRank(['R1', 'R2', 'R3', 'R4'], 'R4')).toBe('R4');
    expect(suggestedRank(['R1', 'R2'], null)).toBe('R1');
    expect(suggestedRank(['R1', 'R2'], 'Leader')).toBe('R1');
  });

  it('gives nothing when the actor may give no rank', () => {
    expect(suggestedRank([], 'R2')).toBeNull();
  });
});
