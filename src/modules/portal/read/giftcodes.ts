import { and, desc, gte, inArray } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { giftCodeRedemptions, giftCodes } from '../../../core/db/schema.ts';
import { backfillSince } from '../../giftcodes/rules.ts';
import type { PlayerAccount } from '../../members/types.ts';
import type { PortalGiftCodes } from '../api/types.ts';

/** The codes of the last `backfillDays` days, closed ones too, with the result of each account of the person. */
export async function readGiftCodes(
  db: Db,
  input: { accounts: readonly PlayerAccount[]; paused: boolean; backfillDays: number; now: Date },
): Promise<PortalGiftCodes> {
  const codes = await db
    .select({ code: giftCodes.code, firstSeenAt: giftCodes.firstSeenAt })
    .from(giftCodes)
    .where(gte(giftCodes.firstSeenAt, backfillSince(input.now, input.backfillDays)))
    .orderBy(desc(giftCodes.firstSeenAt), giftCodes.code);
  const fids = input.accounts.map((a) => a.fid);
  // Only the results of the codes of the window, for the accounts of the person.
  const rows =
    codes.length === 0 || fids.length === 0
      ? []
      : await db
          .select()
          .from(giftCodeRedemptions)
          .where(
            and(
              inArray(giftCodeRedemptions.fid, fids),
              inArray(
                giftCodeRedemptions.code,
                codes.map((c) => c.code),
              ),
            ),
          );
  const byCode = new Map<string, typeof rows>();
  for (const r of rows) byCode.set(r.code, [...(byCode.get(r.code) ?? []), r]);
  return {
    enabled: true,
    paused: input.paused,
    codes: codes.map((c) => ({
      code: c.code,
      firstSeenAt: c.firstSeenAt.toISOString(),
      // The accounts in the order of the profile: the main one first.
      accounts: input.accounts.flatMap((a) => {
        const r = (byCode.get(c.code) ?? []).find((x) => x.fid === a.fid);
        return r ? [{ fid: a.fid, nickname: a.nickname, status: r.status }] : [];
      }),
    })),
  };
}
