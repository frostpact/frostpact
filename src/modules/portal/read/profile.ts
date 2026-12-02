import type { MemberRow, PlayerAccount } from '../../members/types.ts';
import { memberAttendance } from '../../admin/read/memberData.ts';
import type { Db } from '../../../core/db/client.ts';
import type { PortalAccount, PortalProfile } from '../api/types.ts';

export function toPortalAccount(a: PlayerAccount): PortalAccount {
  return {
    fid: a.fid,
    kind: a.kind,
    nickname: a.nickname,
    furnaceLevel: a.furnaceLevel,
    state: a.kid,
    inGame:
      a.ingameAllianceTag === null && a.ingameRank === null
        ? null
        : { allianceTag: a.ingameAllianceTag, rank: a.ingameRank },
    giftcodes: a.giftcodesEnabled,
  };
}

/** The accounts, and the attendance of an approved member when the events module is on. */
export async function readProfile(
  db: Db,
  input: {
    accounts: readonly PlayerAccount[];
    member: MemberRow | null;
    eventsOn: boolean;
    maxFarmAccounts: number;
    now: Date;
  },
): Promise<PortalProfile> {
  const { member } = input;
  const att =
    input.eventsOn && member?.status === 'approved' ? await memberAttendance(db, member, input.now) : null;
  return {
    accounts: input.accounts.map(toPortalAccount),
    maxFarmAccounts: input.maxFarmAccounts,
    attendance:
      att === null
        ? null
        : {
            rate30: att.rate30,
            rate8w: att.rate8w,
            dots: att.dots.map((d) => ({ name: d.eventName, startsAt: d.startsAt, state: d.state })),
          },
  };
}
