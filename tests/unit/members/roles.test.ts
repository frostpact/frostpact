import { describe, expect, it } from 'vitest';
import type { AllianceRoleRef } from '../../../src/core/actor.ts';
import { diffRoles, expectedRoleIds, keysForRank } from '../../../src/modules/members/roles.ts';

const refs: AllianceRoleRef[] = [
  { allianceId: 1, key: 'member', roleId: 'm1' },
  { allianceId: 1, key: 'r4', roleId: 'r41' },
  { allianceId: 1, key: 'r5', roleId: 'r51' },
  { allianceId: 2, key: 'member', roleId: 'm2' },
  { allianceId: 2, key: 'r4', roleId: 'r42' },
  { allianceId: 2, key: 'r5', roleId: 'r52' },
];

describe('roles', () => {
  it('maps ranks to role keys', () => {
    expect(keysForRank('R1')).toEqual(['member']);
    expect(keysForRank('R3')).toEqual(['member']);
    expect(keysForRank('R4')).toEqual(['member', 'r4']);
    expect(keysForRank('R5')).toEqual(['member', 'r5']);
  });

  it('expects roles only for approved members, in their own alliance', () => {
    expect(expectedRoleIds({ allianceId: 1, rank: 'R3', status: 'approved' }, refs)).toEqual(new Set(['m1']));
    expect(expectedRoleIds({ allianceId: 2, rank: 'R5', status: 'approved' }, refs)).toEqual(
      new Set(['m2', 'r52']),
    );
    for (const status of ['pending', 'rejected', 'left'] as const) {
      expect(expectedRoleIds({ allianceId: 1, rank: 'R4', status }, refs)).toEqual(new Set());
    }
    expect(expectedRoleIds(null, refs)).toEqual(new Set());
  });

  it('adds missing roles and removes only managed extras', () => {
    const managed = new Set(refs.map((r) => r.roleId));
    expect(diffRoles(['m2', 'guest', 'other'], new Set(['m1', 'r41']), managed)).toEqual({
      added: ['m1', 'r41'],
      removed: ['m2'],
    });
    expect(diffRoles(['m1'], new Set(['m1']), managed)).toEqual({ added: [], removed: [] });
  });
});
