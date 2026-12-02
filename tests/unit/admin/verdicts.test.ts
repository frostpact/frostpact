import { describe, expect, it } from 'vitest';
import {
  canActOnMember,
  RANKS,
  type Actor,
  type ActorLevel,
  type Rank,
} from '../../../src/core/permissions.ts';
import {
  actOnMember,
  firstNo,
  manageEvents,
  memberActions,
  no,
  OK,
  reviewVerdict,
} from '../../../src/modules/admin/verdicts.ts';
import type { MemberRow, MemberStatus } from '../../../src/modules/members/types.ts';
import { testIdentity } from '../../helpers/people.ts';

const ELM = 1;
const OAK = 2;
/** `name` is the fake snowflake; the rules compare the identities (testIdentity). */
const actor = (
  level: ActorLevel,
  allianceId: number | null,
  name = `staff-${level}`,
  isAdmin = false,
): Actor => ({
  identityId: testIdentity(name),
  discordUserId: name,
  isAdmin,
  isModerator: false,
  allianceId,
  level,
});
const admin = actor(0, null, 'root', true);
const r4 = actor(4, ELM, 'dax');
const r5 = actor(5, ELM, 'vik');
const member = (
  name: string,
  rank: Rank,
  allianceId = ELM,
  status: MemberStatus = 'approved',
): MemberRow => ({
  identityId: testIdentity(name),
  discordUserId: name,
  allianceId,
  rank,
  status,
  reviewMessageId: null,
  requestedAt: new Date('2026-11-01T00:00:00Z'),
  approvedBy: status === 'approved' ? testIdentity('seed') : null,
  approvedAt: status === 'approved' ? new Date('2026-11-02T00:00:00Z') : null,
  rejectedReason: null,
  rejectedAt: null,
  previouslyApproved: false,
});
const ctx = { nickname: 'Ana', inServer: true, activeAllianceIds: [ELM, OAK] };

describe('actOnMember', () => {
  it('gives the reason of the rule of canActOnMember that fails', () => {
    expect(actOnMember(r4, member('ana', 'R3'))).toEqual(OK);
    expect(actOnMember(r4, member('bo', 'R4'))).toEqual(no('Only staff above R4 can do this.'));
    expect(actOnMember(r4, member('dax', 'R4'))).toEqual(no('You cannot change your own membership.'));
    expect(actOnMember(r4, member('nia', 'R2', OAK))).toEqual(no('This member is in another alliance.'));
    expect(actOnMember(admin, member('root', 'R5'))).toEqual(OK);
  });

  it('says yes exactly when canActOnMember does', () => {
    const actors = [admin, r4, r5, actor(4, OAK, 'mira'), actor(5, OAK, 'oren')];
    for (const a of actors) {
      for (const rank of RANKS) {
        const self = a.discordUserId ?? '';
        for (const [name, allianceId] of [
          ['ana', ELM],
          ['nia', OAK],
          [self, a.allianceId ?? ELM],
        ] as const) {
          const m = member(name, rank, allianceId);
          expect(actOnMember(a, m).ok, `${self} on ${name} ${rank}`).toBe(canActOnMember(a, m));
        }
      }
    }
  });
});

describe('memberActions', () => {
  it('lets an R4 change an R2 to the ranks below R4, move and remove, not give the Diplomat role', () => {
    expect(memberActions(r4, member('ana', 'R2'), ctx)).toEqual({
      rank: OK,
      rankOptions: ['R1', 'R3'],
      transfer: OK,
      transferTo: [String(OAK)],
      remove: OK,
      diplomat: no('Only R5 and Admins can give the Diplomat role.'),
    });
  });

  it('lets an R5 give R4 and the Diplomat role, an Admin every rank', () => {
    expect(memberActions(r5, member('ana', 'R3'), ctx)).toMatchObject({
      rankOptions: ['R1', 'R2', 'R4'],
      diplomat: OK,
    });
    expect(memberActions(admin, member('ana', 'R3'), ctx).rankOptions).toEqual(['R1', 'R2', 'R4', 'R5']);
  });

  it('refuses everything with the same reason when the actor cannot act on the member', () => {
    const reason = no('Only staff above R4 can do this.');
    expect(memberActions(r4, member('bo', 'R4'), ctx)).toMatchObject({
      rank: reason,
      rankOptions: [],
      transfer: reason,
      transferTo: [],
      remove: reason,
    });
  });

  it('keeps a member who is not approved read-only, the Diplomat role too', () => {
    const notApproved = no('Ana is not an approved member.');
    expect(memberActions(admin, member('ana', 'R1', ELM, 'pending'), ctx)).toEqual({
      rank: notApproved,
      rankOptions: [],
      transfer: notApproved,
      transferTo: [],
      remove: notApproved,
      diplomat: notApproved,
    });
  });

  it('says why: no other alliance to move to, and no Diplomat role outside the server', () => {
    const alone = { ...ctx, activeAllianceIds: [ELM], inServer: false };
    expect(memberActions(admin, member('ana', 'R3'), alone)).toMatchObject({
      transfer: no('There is no other active alliance.'),
      transferTo: [],
      diplomat: no('This user is not in the server.'),
    });
  });

  it('gives no Diplomat role to a member without Discord, as the Diplomat role route refuses it', () => {
    const portal = { ...member('ana', 'R3'), discordUserId: null };
    expect(memberActions(r5, portal, { ...ctx, inServer: false })).toMatchObject({
      rank: OK,
      diplomat: no('This member has no Discord account.'),
    });
  });
});

describe('reviewVerdict', () => {
  it('lets the staff of the alliance review, never the own request unless Admin', () => {
    const ranks: Rank[] = ['R1', 'R2', 'R3'];
    expect(reviewVerdict(r4, member('cy', 'R1', ELM, 'pending'), ranks)).toEqual(OK);
    expect(reviewVerdict(r4, member('nia', 'R1', OAK, 'pending'), ranks)).toEqual(
      no('This request is for another alliance.'),
    );
    expect(reviewVerdict(r4, member('dax', 'R1', ELM, 'pending'), ranks)).toEqual(
      no('You cannot review your own request.'),
    );
    expect(reviewVerdict(admin, member('root', 'R1', ELM, 'pending'), ranks)).toEqual(OK);
    expect(reviewVerdict(r4, member('cy', 'R1', ELM, 'pending'), [])).toEqual(
      no("You don't have permission to do this."),
    );
  });
});

describe('firstNo', () => {
  it('gives the first refusal or OK', () => {
    expect(firstNo(OK, no('a'), no('b'))).toEqual(no('a'));
    expect(firstNo(OK, OK)).toEqual(OK);
  });
});

describe('manageEvents', () => {
  it('lets the staff of the alliance manage its events and only the Admins the state events', () => {
    expect(manageEvents(actor(4, ELM), ELM)).toEqual(OK);
    expect(manageEvents(actor(5, ELM), OAK)).toEqual(no('This event belongs to another alliance.'));
    expect(manageEvents(actor(5, ELM), null)).toEqual(no('Only Admins manage state events.'));
    expect(manageEvents(actor(0, null, 'root', true), null)).toEqual(OK);
    expect(manageEvents(actor(0, null, 'root', true), OAK)).toEqual(OK);
  });
});
