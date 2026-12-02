import { and, asc, eq, getTableColumns, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { isUniqueViolation } from '../../core/db/errors.ts';
import { identities, members, playerAccounts } from '../../core/db/schema.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { Rank } from '../../core/permissions.ts';
import { wasApprovedBefore } from './rules.ts';
import { membersStrings as s } from './strings.ts';
import type { AccountData, AccountKind, MemberRow, MemberStatus, PlayerAccount } from './types.ts';

export interface FidOwner {
  identityId: IdentityId;
  status: MemberStatus;
  kind: AccountKind;
}

export interface DueAccount extends PlayerAccount {
  allianceId: number;
  /** The snowflake of the owner; null for a person without Discord. */
  discordUserId: string | null;
}

export type SyncedData = Omit<AccountData, 'fid' | 'dataSource'>;

/** The member columns a registration sets, apart from `previously_approved` (worked out from the row as it was). */
type RegistrationFields = Required<Omit<typeof members.$inferInsert, 'identityId' | 'previouslyApproved'>>;

const ACTIVE: MemberStatus[] = ['pending', 'approved'];

export class MemberRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async get(identityId: IdentityId): Promise<MemberRow | null> {
    const [row] = await this.db
      .select({ m: members, discordUserId: identities.discordUserId })
      .from(members)
      .leftJoin(identities, eq(identities.id, members.identityId))
      .where(eq(members.identityId, identityId));
    return row ? toMember(row.m, row.discordUserId) : null;
  }

  async listAll(): Promise<MemberRow[]> {
    const rows = await this.db
      .select({ m: members, discordUserId: identities.discordUserId })
      .from(members)
      .leftJoin(identities, eq(identities.id, members.identityId))
      .orderBy(asc(identities.discordUserId), asc(members.identityId));
    return rows.map((r) => toMember(r.m, r.discordUserId));
  }

  async listPending(allianceId: number): Promise<MemberRow[]> {
    const rows = await this.db
      .select({ m: members, discordUserId: identities.discordUserId })
      .from(members)
      .leftJoin(identities, eq(identities.id, members.identityId))
      .where(and(eq(members.allianceId, allianceId), eq(members.status, 'pending')))
      .orderBy(asc(members.requestedAt));
    return rows.map((r) => toMember(r.m, r.discordUserId));
  }

  async accounts(identityId: IdentityId): Promise<PlayerAccount[]> {
    const rows = await this.db
      .select()
      .from(playerAccounts)
      .where(eq(playerAccounts.identityId, identityId))
      .orderBy(sql`${playerAccounts.kind} <> 'main'`, asc(playerAccounts.fid));
    return rows.map(toAccount);
  }

  async mainAccount(identityId: IdentityId): Promise<PlayerAccount | null> {
    const [row] = await this.db
      .select()
      .from(playerAccounts)
      .where(and(eq(playerAccounts.identityId, identityId), eq(playerAccounts.kind, 'main')));
    return row ? toAccount(row) : null;
  }

  async fidOwner(fid: string): Promise<FidOwner | null> {
    const [row] = await this.db
      .select({ identityId: members.identityId, status: members.status, kind: playerAccounts.kind })
      .from(playerAccounts)
      .innerJoin(members, eq(members.identityId, playerAccounts.identityId))
      .where(eq(playerAccounts.fid, fid));
    return row ?? null;
  }

  /** A new or repeated registration request: back to pending, with `data` as the main account. */
  async submitRequest(
    identityId: IdentityId,
    allianceId: number,
    data: AccountData,
    now: Date,
  ): Promise<MemberRow> {
    const row = await this.register(
      identityId,
      data,
      now,
      {
        allianceId,
        rank: 'R1',
        status: 'pending',
        reviewMessageId: null,
        requestedAt: now,
        approvedBy: null,
        approvedAt: null,
        rejectedReason: null,
        rejectedAt: null,
      },
      // Never over an approved member: the caller's checks ran before this transaction, so the row may have been approved since.
      sql`${members.status} <> 'approved'`,
      () => new UserFacingError(s.fidTaken, { key: ERROR_KEYS.fidTaken }),
    );
    if (!row) throw new UserFacingError(s.alreadyMember, { key: ERROR_KEYS.alreadyMember });
    return row;
  }

  /**
   * A registration by the staff (/member add): approved at once, with `data` as the main account. Null when the
   * user is approved or has a request waiting with its card: the checks ran before this transaction, so the row may
   * have changed since, and then nothing is written.
   */
  async addApproved(
    identityId: IdentityId,
    allianceId: number,
    data: AccountData,
    rank: Rank,
    by: IdentityId,
    now: Date,
  ): Promise<MemberRow | null> {
    return this.register(
      identityId,
      data,
      now,
      {
        allianceId,
        rank,
        status: 'approved',
        reviewMessageId: null,
        requestedAt: now,
        approvedBy: by,
        approvedAt: now,
        rejectedReason: null,
        rejectedAt: null,
      },
      sql`${members.status} <> 'approved' and not (${members.status} = 'pending' and ${members.reviewMessageId} is not null)`,
      () => new UserFacingError(s.addFidTaken(data.fid)),
    );
  }

  /**
   * The member row and its main account in one transaction, for submitRequest and addApproved: the row is inserted,
   * or updated where `overwritable` holds (else null, and nothing is written); `data` becomes the main account, with
   * gift codes on. A Player ID that another active member holds fails with `fidTaken`.
   */
  private async register(
    identityId: IdentityId,
    data: AccountData,
    now: Date,
    fields: RegistrationFields,
    overwritable: SQL,
    /** The error of a Player ID another active member holds (the unique index decides). */
    taken: () => UserFacingError,
  ): Promise<MemberRow | null> {
    try {
      return await this.db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(members)
          .where(eq(members.identityId, identityId))
          .for('update');
        const values = {
          ...fields,
          previouslyApproved: wasApprovedBefore(existing ?? null),
        };
        const [row] = await tx
          .insert(members)
          .values({ identityId, ...values })
          .onConflictDoUpdate({ target: members.identityId, set: values, setWhere: overwritable })
          .returning();
        if (!row) return null;
        // The Player ID moves here when its owner is this user (e.g. a farm) or left/was rejected.
        await tx.execute(sql`
          delete from player_accounts pa using members m
          where pa.fid = ${data.fid} and m.identity_id = pa.identity_id
            and (m.identity_id = ${identityId} or m.status in ('left', 'rejected'))`);
        await tx
          .delete(playerAccounts)
          .where(and(eq(playerAccounts.identityId, identityId), eq(playerAccounts.kind, 'main')));
        // Gift codes start on for every new registration, also for a member who left (leaving turned them off).
        await tx.insert(playerAccounts).values({
          ...accountValues(data, now),
          identityId,
          kind: 'main',
          giftcodesEnabled: true,
        });
        return toMember(row, await discordOf(tx, identityId));
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw taken();
      throw err;
    }
  }

  async setReviewMessage(identityId: IdentityId, messageId: string): Promise<void> {
    await this.db
      .update(members)
      .set({ reviewMessageId: messageId })
      .where(eq(members.identityId, identityId));
  }

  async approve(identityId: IdentityId, rank: Rank, by: IdentityId, now: Date): Promise<MemberRow | null> {
    const [row] = await this.db
      .update(members)
      .set({ status: 'approved', rank, approvedBy: by, approvedAt: now })
      .where(and(eq(members.identityId, identityId), eq(members.status, 'pending')))
      .returning();
    return row ? toMember(row, await discordOf(this.db, identityId)) : null;
  }

  async reject(identityId: IdentityId, reason: string, now: Date): Promise<MemberRow | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(members)
        .set({ status: 'rejected', rejectedReason: reason, rejectedAt: now })
        .where(and(eq(members.identityId, identityId), eq(members.status, 'pending')))
        .returning();
      if (!row) return null;
      await tx.delete(playerAccounts).where(eq(playerAccounts.identityId, identityId));
      return toMember(row, await discordOf(tx, identityId));
    });
  }

  async setRank(identityId: IdentityId, rank: Rank): Promise<void> {
    await this.db.update(members).set({ rank }).where(eq(members.identityId, identityId));
  }

  async transfer(identityId: IdentityId, allianceId: number): Promise<void> {
    await this.db.update(members).set({ allianceId, rank: 'R1' }).where(eq(members.identityId, identityId));
  }

  /** Pending or approved members become left and their gift codes stop. Returns who changed. */
  async markLeft(ids: readonly IdentityId[]): Promise<IdentityId[]> {
    if (ids.length === 0) return [];
    return this.leave(inArray(members.identityId, [...ids]));
  }

  async markLeftInAlliances(allianceIds: readonly number[]): Promise<IdentityId[]> {
    if (allianceIds.length === 0) return [];
    // One update: the members of the alliances are found and marked in the same statement.
    return this.leave(inArray(members.allianceId, [...allianceIds]));
  }

  /** Marks as left the approved and pending members matching `where`, and turns their gift codes off. */
  private async leave(where: SQL): Promise<IdentityId[]> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .update(members)
        .set({ status: 'left' })
        .where(and(where, inArray(members.status, ACTIVE)))
        .returning({ identityId: members.identityId });
      const ids = rows.map((r) => r.identityId);
      if (ids.length > 0) {
        await tx
          .update(playerAccounts)
          .set({ giftcodesEnabled: false })
          .where(inArray(playerAccounts.identityId, ids));
      }
      return ids;
    });
  }

  async deleteMember(identityId: IdentityId): Promise<boolean> {
    const rows = await this.db
      .delete(members)
      .where(eq(members.identityId, identityId))
      .returning({ identityId: members.identityId });
    return rows.length > 0;
  }

  /** Adds a farm account; true when it has gift codes on (it takes the setting of the main account). */
  async addFarm(identityId: IdentityId, data: AccountData, max: number, now: Date): Promise<boolean> {
    try {
      return await this.db.transaction(async (tx) => {
        // Serialises concurrent additions by the same user, so the limit holds.
        await tx.select().from(members).where(eq(members.identityId, identityId)).for('update');
        const farms = await tx
          .select({ fid: playerAccounts.fid })
          .from(playerAccounts)
          .where(and(eq(playerAccounts.identityId, identityId), eq(playerAccounts.kind, 'farm')));
        if (farms.length >= max)
          throw new UserFacingError(s.tooManyFarms(max), {
            key: ERROR_KEYS.tooManyFarms,
            params: { max },
          });
        await tx.execute(sql`
          delete from player_accounts pa using members m
          where pa.fid = ${data.fid} and m.identity_id = pa.identity_id
            and m.status in ('left', 'rejected')`);
        // A farm takes the gift code setting of the owner's main account: turned off there, it stays off.
        const [main] = await tx
          .select({ giftcodesEnabled: playerAccounts.giftcodesEnabled })
          .from(playerAccounts)
          .where(and(eq(playerAccounts.identityId, identityId), eq(playerAccounts.kind, 'main')));
        const giftcodesEnabled = main?.giftcodesEnabled ?? true;
        await tx.insert(playerAccounts).values({
          ...accountValues(data, now),
          identityId,
          kind: 'farm',
          giftcodesEnabled,
        });
        return giftcodesEnabled;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new UserFacingError(s.fidTaken);
      throw err;
    }
  }

  async removeFarm(identityId: IdentityId, fid: string): Promise<boolean> {
    const rows = await this.db
      .delete(playerAccounts)
      .where(
        and(
          eq(playerAccounts.fid, fid),
          eq(playerAccounts.identityId, identityId),
          eq(playerAccounts.kind, 'farm'),
        ),
      )
      .returning({ fid: playerAccounts.fid });
    return rows.length > 0;
  }

  /**
   * Gift codes on or off for all the user's accounts, or for one. On only for an approved member: the condition is
   * in this update, so the check and the change are one statement. Returns the accounts changed.
   */
  async setGiftcodes(identityId: IdentityId, enabled: boolean, fid?: string): Promise<number> {
    const approved = sql`exists (
      select 1 from members m
      where m.identity_id = player_accounts.identity_id and m.status = 'approved')`;
    const rows = await this.db
      .update(playerAccounts)
      .set({ giftcodesEnabled: enabled })
      .where(
        and(
          eq(playerAccounts.identityId, identityId),
          fid === undefined ? undefined : eq(playerAccounts.fid, fid),
          enabled ? approved : undefined,
        ),
      )
      .returning({ fid: playerAccounts.fid });
    return rows.length;
  }

  async dueForSync(kind: AccountKind, cutoff: Date, limit: number): Promise<DueAccount[]> {
    const rows = await this.db
      .select({
        ...getTableColumns(playerAccounts),
        allianceId: members.allianceId,
        discordUserId: identities.discordUserId,
      })
      .from(playerAccounts)
      .innerJoin(members, eq(members.identityId, playerAccounts.identityId))
      .leftJoin(identities, eq(identities.id, playerAccounts.identityId))
      .where(
        and(
          eq(playerAccounts.kind, kind),
          eq(members.status, 'approved'),
          or(isNull(playerAccounts.lastSyncedAt), lt(playerAccounts.lastSyncedAt, cutoff)),
        ),
      )
      .orderBy(sql`${playerAccounts.lastSyncedAt} asc nulls first`, asc(playerAccounts.fid))
      .limit(limit);
    return rows.map(({ allianceId, discordUserId, ...account }) => ({
      ...toAccount(account),
      allianceId,
      discordUserId,
    }));
  }

  async updateMainSync(fid: string, data: SyncedData, mismatchDays: number, now: Date): Promise<void> {
    await this.db
      .update(playerAccounts)
      .set({ ...data, dataSource: 'whiteoutstats', allianceMismatchDays: mismatchDays, lastSyncedAt: now })
      .where(eq(playerAccounts.fid, fid));
  }

  async updateFarmKid(fid: string, kid: number | null, now: Date): Promise<void> {
    await this.db.update(playerAccounts).set({ kid, lastSyncedAt: now }).where(eq(playerAccounts.fid, fid));
  }

  async touchSynced(fid: string, now: Date): Promise<void> {
    await this.db.update(playerAccounts).set({ lastSyncedAt: now }).where(eq(playerAccounts.fid, fid));
  }
}

function accountValues(data: AccountData, now: Date) {
  return {
    fid: data.fid,
    nickname: data.nickname,
    furnaceLevel: data.furnaceLevel,
    kid: data.kid,
    dataSource: data.dataSource,
    ingameAllianceTag: data.ingameAllianceTag,
    ingameRank: data.ingameRank,
    lastSyncedAt: data.dataSource === 'whiteoutstats' ? now : null,
  };
}

/** The snowflake of a person, read in the same transaction as the write that returned the row. */
async function discordOf(q: Pick<Db, 'select'>, identityId: IdentityId): Promise<string | null> {
  const [row] = await q
    .select({ discordUserId: identities.discordUserId })
    .from(identities)
    .where(eq(identities.id, identityId));
  return row?.discordUserId ?? null;
}

function toMember(row: typeof members.$inferSelect, discordUserId: string | null): MemberRow {
  return {
    identityId: row.identityId,
    discordUserId,
    allianceId: row.allianceId,
    rank: row.rank,
    status: row.status,
    reviewMessageId: row.reviewMessageId,
    requestedAt: row.requestedAt,
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt,
    rejectedReason: row.rejectedReason,
    rejectedAt: row.rejectedAt,
    previouslyApproved: row.previouslyApproved,
  };
}

function toAccount(row: typeof playerAccounts.$inferSelect): PlayerAccount {
  return {
    fid: row.fid,
    identityId: row.identityId,
    kind: row.kind,
    nickname: row.nickname,
    furnaceLevel: row.furnaceLevel,
    kid: row.kid,
    dataSource: row.dataSource,
    ingameAllianceTag: row.ingameAllianceTag,
    ingameRank: row.ingameRank,
    allianceMismatchDays: row.allianceMismatchDays,
    lastSyncedAt: row.lastSyncedAt,
    giftcodesEnabled: row.giftcodesEnabled,
  };
}
