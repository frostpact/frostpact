import { describe, expect, it } from 'vitest';
import {
  assignableRanks,
  canActOnMember,
  canAssignDiplomat,
  canChangeRank,
  canChangeSuggestionStatus,
  canCreateSharedTemp,
  canManageCommonChannels,
  canManageEvents,
  canSeeAttendance,
  canSilence,
  canUsePanel,
  isRank,
  isStaffOf,
  type Actor,
  type MemberTarget,
} from '../../../src/core/permissions.ts';
import { asIdentityId } from '../../../src/core/identity/types.ts';
import { testIdentity } from '../../helpers/people.ts';

const admin: Actor = {
  identityId: testIdentity('admin'),
  discordUserId: 'admin',
  isAdmin: true,
  isModerator: false,
  allianceId: null,
  level: 0,
};
const r5: Actor = {
  identityId: testIdentity('r5'),
  discordUserId: 'r5',
  isAdmin: false,
  isModerator: false,
  allianceId: 1,
  level: 5,
};
const r4: Actor = {
  identityId: testIdentity('r4'),
  discordUserId: 'r4',
  isAdmin: false,
  isModerator: false,
  allianceId: 1,
  level: 4,
};
const member: Actor = {
  identityId: testIdentity('m'),
  discordUserId: 'm',
  isAdmin: false,
  isModerator: false,
  allianceId: 1,
  level: 1,
};
const otherR5: Actor = {
  identityId: testIdentity('o5'),
  discordUserId: 'o5',
  isAdmin: false,
  isModerator: false,
  allianceId: 2,
  level: 5,
};
const moderator: Actor = {
  identityId: testIdentity('mod'),
  discordUserId: 'mod',
  isAdmin: false,
  isModerator: true,
  allianceId: null,
  level: 0,
};
const target = (rank: MemberTarget['rank'], allianceId = 1, userId = 't'): MemberTarget => ({
  identityId: testIdentity(userId),
  allianceId,
  rank,
});

describe('assignableRanks', () => {
  it('lets an admin assign every rank', () => {
    expect(assignableRanks(admin, 1)).toEqual(['R1', 'R2', 'R3', 'R4', 'R5']);
  });
  it('lets an R5 assign up to R4 in their alliance', () => {
    expect(assignableRanks(r5, 1)).toEqual(['R1', 'R2', 'R3', 'R4']);
  });
  it('lets an R4 assign up to R3 in their alliance', () => {
    expect(assignableRanks(r4, 1)).toEqual(['R1', 'R2', 'R3']);
  });
  it('gives nothing to members or to staff of other alliances', () => {
    expect(assignableRanks(member, 1)).toEqual([]);
    expect(assignableRanks(otherR5, 1)).toEqual([]);
  });
});

describe('canActOnMember', () => {
  it('requires a strictly higher rank in the same alliance', () => {
    expect(canActOnMember(r4, target('R3'))).toBe(true);
    expect(canActOnMember(r4, target('R4'))).toBe(false);
    expect(canActOnMember(r5, target('R4'))).toBe(true);
    expect(canActOnMember(r5, target('R5'))).toBe(false);
    expect(canActOnMember(otherR5, target('R1'))).toBe(false);
  });
  it('never lets staff act on themselves', () => {
    expect(canActOnMember(r5, target('R1', 1, 'r5'))).toBe(false);
  });
  it('lets an admin act on anyone', () => {
    expect(canActOnMember(admin, target('R5'))).toBe(true);
  });
});

describe('canChangeRank', () => {
  it('lets an R5 promote to R4 but not to R5', () => {
    expect(canChangeRank(r5, target('R3'), 'R4')).toBe(true);
    expect(canChangeRank(r5, target('R4'), 'R5')).toBe(false);
  });
  it('stops an R4 from creating another R4', () => {
    expect(canChangeRank(r4, target('R2'), 'R4')).toBe(false);
    expect(canChangeRank(r4, target('R2'), 'R3')).toBe(true);
  });
  it('lets only an admin appoint an R5', () => {
    expect(canChangeRank(admin, target('R4'), 'R5')).toBe(true);
  });
});

describe('server-wide rules', () => {
  it('lets any R5 or admin assign Diplomat, manage common channels and create shared temp channels', () => {
    for (const check of [canAssignDiplomat, canManageCommonChannels, canCreateSharedTemp]) {
      expect(check(admin)).toBe(true);
      expect(check(otherR5)).toBe(true);
      expect(check(r4)).toBe(false);
      expect(check(member)).toBe(false);
    }
  });
  it('identifies alliance staff', () => {
    expect(isStaffOf(r4, 1)).toBe(true);
    expect(isStaffOf(r4, 2)).toBe(false);
    expect(isStaffOf(member, 1)).toBe(false);
    expect(isStaffOf(admin, 2)).toBe(true);
  });
  it('recognises rank strings', () => {
    expect(isRank('R3')).toBe(true);
    expect(isRank('R6')).toBe(false);
  });
});

describe('Moderator', () => {
  it('gets none of the Admin or alliance staff rules', () => {
    expect(assignableRanks(moderator, 1)).toEqual([]);
    expect(canActOnMember(moderator, target('R1'))).toBe(false);
    expect(canChangeRank(moderator, target('R1'), 'R2')).toBe(false);
    for (const check of [canAssignDiplomat, canManageCommonChannels, canCreateSharedTemp]) {
      expect(check(moderator)).toBe(false);
    }
    expect(isStaffOf(moderator, 1)).toBe(false);
    expect(canManageEvents(moderator, 1)).toBe(false);
    expect(canManageEvents(moderator, null)).toBe(false);
    expect(canSeeAttendance(moderator, null)).toBe(false);
  });
});

describe('event permissions', () => {
  it('lets the staff of an alliance manage its events, and only Admins manage state events', () => {
    expect(canManageEvents(r4, 1)).toBe(true);
    expect(canManageEvents(r5, 1)).toBe(true);
    expect(canManageEvents(member, 1)).toBe(false);
    expect(canManageEvents(otherR5, 1)).toBe(false);
    expect(canManageEvents(admin, 1)).toBe(true);
    expect(canManageEvents(admin, null)).toBe(true);
    expect(canManageEvents(r5, null)).toBe(false);
  });

  it('shows the attendance of state events to every R4+ and Admin', () => {
    expect(canSeeAttendance(r4, 1)).toBe(true);
    expect(canSeeAttendance(otherR5, 1)).toBe(false);
    expect(canSeeAttendance(member, 1)).toBe(false);
    expect(canSeeAttendance(otherR5, null)).toBe(true);
    expect(canSeeAttendance(member, null)).toBe(false);
    expect(canSeeAttendance(admin, null)).toBe(true);
  });
});

describe('suggestion permissions', () => {
  it("lets the R5 of the author's alliance and the Admins change the status, not an R4", () => {
    expect(canChangeSuggestionStatus(r5, 1)).toBe(true);
    expect(canChangeSuggestionStatus(admin, 1)).toBe(true);
    expect(canChangeSuggestionStatus(r4, 1)).toBe(false);
    expect(canChangeSuggestionStatus(member, 1)).toBe(false);
    expect(canChangeSuggestionStatus(otherR5, 1)).toBe(false);
  });

  it('leaves a suggestion without alliance to the Admins and the Moderators', () => {
    expect(canChangeSuggestionStatus(admin, null)).toBe(true);
    expect(canChangeSuggestionStatus(moderator, null)).toBe(true);
    expect(canChangeSuggestionStatus(r5, null)).toBe(false);
  });

  it('lets a Moderator change the status of any suggestion', () => {
    expect(canChangeSuggestionStatus(moderator, 1)).toBe(true);
    expect(canChangeSuggestionStatus(moderator, 2)).toBe(true);
  });
});

describe('canSilence', () => {
  it('is true for an Admin and for a Moderator', () => {
    expect(canSilence(admin, target('R5'))).toBe(true);
    expect(canSilence(moderator, target('R5'))).toBe(true);
  });
  it('is true for who can act on the member', () => {
    expect(canSilence(r4, target('R2'))).toBe(true);
  });
  it('is false for an R4 of another alliance, for a lower rank and for oneself', () => {
    expect(canSilence(r4, target('R2', 2))).toBe(false);
    expect(canSilence(member, target('R1'))).toBe(false);
    expect(canSilence(r4, target('R1', 1, 'r4'))).toBe(false);
  });
});

describe('canUsePanel', () => {
  const base = {
    identityId: asIdentityId('00000000-0000-4000-8000-000000000001'),
    discordUserId: null,
    isModerator: false,
    allianceId: 1,
  };
  it('lets in the Admins, R4 and R5 only', () => {
    expect(canUsePanel({ ...base, isAdmin: true, allianceId: null, level: 0 })).toBe(true);
    expect(canUsePanel({ ...base, isAdmin: false, level: 5 })).toBe(true);
    expect(canUsePanel({ ...base, isAdmin: false, level: 4 })).toBe(true);
    expect(canUsePanel({ ...base, isAdmin: false, level: 1 })).toBe(false);
    expect(canUsePanel({ ...base, isAdmin: false, isModerator: true, allianceId: null, level: 0 })).toBe(
      false,
    );
  });

  it('gives the attendance of the state events to who can use the panel, and to nobody else', () => {
    for (const a of [admin, r5, r4, member, otherR5, moderator]) {
      expect(canSeeAttendance(a, null), JSON.stringify(a)).toBe(canUsePanel(a));
    }
  });
});
