import { and, asc, eq, gt, inArray, lte, or, sql } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import { alliances, giftCodeQueue, giftCodeRedemptions, giftCodes } from '../../core/db/schema.ts';
import {
  REDEMPTION_STATUSES,
  type ClosedStatus,
  type CodeSource,
  type DueRedemption,
  type FinalStatus,
  type GiftCodeRow,
  type GiftCodeStatus,
  type ProfileCode,
  type QueueState,
  type RedemptionCounts,
  type TargetAccount,
} from './types.ts';

/**
 * Codes that still take requests: a code equal to one of these but for letter case is the same code. Keep this list
 * equal to the predicate of the unique index gift_codes_live_lower (src/core/db/schema.ts, migration 0007).
 */
const LIVE: GiftCodeStatus[] = ['validating', 'active', 'completed'];

const CLOSED_ERROR: Record<ClosedStatus, string> = {
  invalid: 'code not valid',
  expired: 'code expired',
  used_up: 'code used up',
};

/**
 * First key of the advisory lock that backfill and closeCode take at the start of their transaction. Without it a
 * close and a backfill of the same code at the same time, in either order, left the rows of the backfill pending on
 * the closed code (both orders reproduced in tests).
 */
const BACKFILL_CLOSE_LOCK = 2_026_300;

/** The state used for an account: its own, or its alliance's for a main account. */
const EFFECTIVE_KID = sql`coalesce(pa.kid, case when pa.kind = 'main' then a.kid end)`;
/** An approved member's account with gift codes on (on by default, the owner turns them off). */
const ELIGIBLE = sql`m.status = 'approved' and pa.giftcodes_enabled`;

interface TargetRow extends Record<string, unknown> {
  fid: string;
  identity_id: IdentityId;
  discord_user_id: string | null;
  kind: 'main' | 'farm';
  nickname: string;
  kid: number | null;
}

export class GiftCodeRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  // Codes

  /**
   * A new code, validating. Not added when the same code is known, or one equal but for letter case still takes
   * requests (validating, active, completed): `added` is false and `row` is the known one.
   */
  async addCode(
    code: string,
    source: CodeSource,
    addedBy: IdentityId | null,
    now: Date,
  ): Promise<{ added: boolean; row: GiftCodeRow }> {
    const before = await this.known(code);
    if (before) return { added: false, row: before };
    const [row] = await this.db
      .insert(giftCodes)
      .values({ code, source, addedBy, firstSeenAt: now })
      .onConflictDoNothing()
      .returning();
    if (row) return { added: true, row: toCode(row) };
    const after = await this.known(code);
    if (!after) throw new Error(`gift code ${code} vanished`);
    return { added: false, row: after };
  }

  /** True when addCode would not add the code: the same code is known, or one equal but for letter case is live. */
  async isKnown(code: string): Promise<boolean> {
    return (await this.known(code)) !== null;
  }

  private async known(code: string): Promise<GiftCodeRow | null> {
    const [row] = await this.db
      .select()
      .from(giftCodes)
      .where(
        or(
          eq(giftCodes.code, code),
          and(sql`lower(${giftCodes.code}) = lower(${code})`, inArray(giftCodes.status, LIVE)),
        ),
      )
      .orderBy(sql`${giftCodes.code} = ${code} desc`)
      .limit(1);
    return row ? toCode(row) : null;
  }

  async getCode(code: string): Promise<GiftCodeRow | null> {
    const [row] = await this.db.select().from(giftCodes).where(eq(giftCodes.code, code));
    return row ? toCode(row) : null;
  }

  /** The oldest validating code whose next check is due. */
  async nextValidating(now: Date): Promise<GiftCodeRow | null> {
    const [row] = await this.db
      .select()
      .from(giftCodes)
      .where(
        and(
          eq(giftCodes.status, 'validating'),
          or(sql`${giftCodes.nextAttemptAt} is null`, lte(giftCodes.nextAttemptAt, now)),
        ),
      )
      .orderBy(asc(giftCodes.firstSeenAt), asc(giftCodes.code))
      .limit(1);
    return row ? toCode(row) : null;
  }

  async retryCanary(code: string, attempts: number, at: Date): Promise<void> {
    await this.db
      .update(giftCodes)
      .set({ attempts, nextAttemptAt: at })
      .where(and(eq(giftCodes.code, code), eq(giftCodes.status, 'validating')));
  }

  /**
   * Validating → active, with a pending row for every account with gift codes on. Returns how many; 0, and no rows,
   * when the code is not validating (closed, already active, unknown).
   */
  async activate(code: string, now: Date): Promise<number> {
    return this.db.transaction(async (tx) => {
      const changed = await tx
        .update(giftCodes)
        .set({ status: 'active', validatedAt: now, nextAttemptAt: null })
        .where(and(eq(giftCodes.code, code), eq(giftCodes.status, 'validating')))
        .returning({ code: giftCodes.code });
      if (changed.length === 0) return 0;
      const added = await tx.execute(sql`
        insert into gift_code_redemptions (code, fid, status, attempts, updated_at)
        select ${code}, pa.fid, 'pending', 0, ${now}
        from player_accounts pa join members m on m.identity_id = pa.identity_id
        where ${ELIGIBLE}
        on conflict do nothing`);
      return added.rowCount ?? 0;
    });
  }

  /**
   * The game closed the code for everyone: its pending rows are skipped. A backfill in progress is waited for, so
   * the rows it adds are skipped too.
   */
  async closeCode(code: string, status: ClosedStatus, now: Date): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${BACKFILL_CLOSE_LOCK}, 0)`);
      await tx.update(giftCodes).set({ status, nextAttemptAt: null }).where(eq(giftCodes.code, code));
      await tx
        .update(giftCodeRedemptions)
        .set({ status: 'skipped', lastError: CLOSED_ERROR[status], nextAttemptAt: null, updatedAt: now })
        .where(and(eq(giftCodeRedemptions.code, code), eq(giftCodeRedemptions.status, 'pending')));
    });
  }

  /** Active → completed when no row is pending. True when it changed. */
  async completeIfDone(code: string): Promise<boolean> {
    const rows = await this.db
      .update(giftCodes)
      .set({ status: 'completed' })
      .where(
        and(
          eq(giftCodes.code, code),
          eq(giftCodes.status, 'active'),
          sql`not exists (select 1 from gift_code_redemptions r where r.code = ${code} and r.status = 'pending')`,
        ),
      )
      .returning({ code: giftCodes.code });
    return rows.length > 0;
  }

  async setProgressMessage(code: string, messageId: string): Promise<void> {
    await this.db.update(giftCodes).set({ progressMessageId: messageId }).where(eq(giftCodes.code, code));
  }

  async counts(code: string): Promise<RedemptionCounts> {
    const rows = await this.db
      .select({ status: giftCodeRedemptions.status, n: sql<number>`count(*)::int` })
      .from(giftCodeRedemptions)
      .where(eq(giftCodeRedemptions.code, code))
      .groupBy(giftCodeRedemptions.status);
    return toCounts(rows);
  }

  // Accounts

  /**
   * New accounts (approved members, gift codes on) get a pending row for every active or completed code first
   * seen since `since`. Then every completed code with a pending row is active again, whatever its age:
   * the codes that just got rows, and a code that completeIfDone may have closed while an earlier backfill was adding
   * a row to it (a possible interleaving, seen only by forcing the steps by hand, not in a test). Returns the rows
   * added. A close in progress is waited for, so a code it closed gets no rows.
   */
  async backfill(since: Date, now: Date): Promise<number> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${BACKFILL_CLOSE_LOCK}, 0)`);
      const added = await tx.execute(sql`
        insert into gift_code_redemptions (code, fid, status, attempts, updated_at)
        select gc.code, pa.fid, 'pending', 0, ${now}
        from gift_codes gc
        cross join player_accounts pa
        join members m on m.identity_id = pa.identity_id
        where gc.status in ('active', 'completed') and gc.first_seen_at >= ${since} and ${ELIGIBLE}
        on conflict do nothing`);
      await tx
        .update(giftCodes)
        .set({ status: 'active' })
        .where(
          and(
            eq(giftCodes.status, 'completed'),
            sql`exists (select 1 from gift_code_redemptions r where r.code = gift_codes.code and r.status = 'pending')`,
          ),
        );
      return added.rowCount ?? 0;
    });
  }

  /** A registered account by Player ID, whatever its gift code setting. */
  async account(fid: string): Promise<TargetAccount | null> {
    const res = await this.db.execute<TargetRow>(sql`
      select pa.fid, pa.identity_id, i.discord_user_id, pa.kind, pa.nickname, ${EFFECTIVE_KID} as kid
      from player_accounts pa
      join members m on m.identity_id = pa.identity_id
      join alliances a on a.id = m.alliance_id
      left join identities i on i.id = pa.identity_id
      where pa.fid = ${fid}`);
    const [row] = res.rows;
    return row ? toTarget(row) : null;
  }

  /** The canary when GIFTCODE_CANARY_FID is unset: the first account with gift codes on and a known state. */
  async firstEligible(): Promise<TargetAccount | null> {
    const res = await this.db.execute<TargetRow>(sql`
      select pa.fid, pa.identity_id, i.discord_user_id, pa.kind, pa.nickname, ${EFFECTIVE_KID} as kid
      from player_accounts pa
      join members m on m.identity_id = pa.identity_id
      join alliances a on a.id = m.alliance_id
      left join identities i on i.id = pa.identity_id
      where ${ELIGIBLE} and ${EFFECTIVE_KID} is not null
      order by pa.kind = 'main' desc, pa.furnace_level desc nulls last, pa.fid
      limit 1`);
    const [row] = res.rows;
    return row ? toTarget(row) : null;
  }

  /** The state of the main alliance (the oldest active one), the canary's fallback. */
  async mainAllianceKid(): Promise<number | null> {
    const [row] = await this.db
      .select({ kid: alliances.kid })
      .from(alliances)
      .where(and(eq(alliances.kind, 'main'), eq(alliances.status, 'active')))
      .orderBy(asc(alliances.id))
      .limit(1);
    return row?.kid ?? null;
  }

  // Redemptions

  /**
   * The next pending row that is due: oldest code first, then main accounts, then by Player ID.
   *
   * No lock on the row: one run of the queue job at a time reads it. The job has a dedupe key, so it has at most one
   * row not yet done (a wake while it runs adds nothing, its next run is written once this one is done); the
   * scheduler claims rows with `skip locked` and runs the jobs of a tick one after the other, and the next tick starts
   * only when this one is over. Read from the code of the scheduler, not from a test of two runs at the same time.
   */
  async nextDue(now: Date): Promise<DueRedemption | null> {
    const res = await this.db.execute<TargetRow & { code: string; attempts: number; eligible: boolean }>(sql`
      select r.code, r.attempts, pa.fid, pa.identity_id, i.discord_user_id, pa.kind, pa.nickname,
        ${EFFECTIVE_KID} as kid, (${ELIGIBLE}) as eligible
      from gift_code_redemptions r
      join gift_codes gc on gc.code = r.code
      join player_accounts pa on pa.fid = r.fid
      join members m on m.identity_id = pa.identity_id
      join alliances a on a.id = m.alliance_id
      left join identities i on i.id = pa.identity_id
      where r.status = 'pending' and gc.status = 'active'
        and (r.next_attempt_at is null or r.next_attempt_at <= ${now})
      order by gc.first_seen_at, gc.code, pa.kind = 'main' desc, r.fid
      limit 1`);
    const [row] = res.rows;
    return row ? { ...toTarget(row), code: row.code, attempts: row.attempts, eligible: row.eligible } : null;
  }

  /** The earliest time after `now` a validating code or a pending row of an active code waits for; null if none. */
  async nextWakeUp(now: Date): Promise<Date | null> {
    const [code] = await this.db
      .select({ at: sql<Date | null>`min(${giftCodes.nextAttemptAt})` })
      .from(giftCodes)
      .where(and(eq(giftCodes.status, 'validating'), gt(giftCodes.nextAttemptAt, now)));
    const [row] = await this.db
      .select({ at: sql<Date | null>`min(${giftCodeRedemptions.nextAttemptAt})` })
      .from(giftCodeRedemptions)
      .innerJoin(giftCodes, eq(giftCodes.code, giftCodeRedemptions.code))
      .where(
        and(
          eq(giftCodeRedemptions.status, 'pending'),
          eq(giftCodes.status, 'active'),
          gt(giftCodeRedemptions.nextAttemptAt, now),
        ),
      );
    const times = [code?.at, row?.at]
      .filter((t): t is Date => t !== null && t !== undefined)
      .map((t) => new Date(t));
    return times.length > 0 ? new Date(Math.min(...times.map((t) => t.getTime()))) : null;
  }

  /** A code to check or a pending row of an active code: the queue job has something to do. */
  async hasWork(): Promise<boolean> {
    const res = await this.db.execute<{ work: boolean }>(sql`
      select exists (select 1 from gift_codes where status = 'validating')
        or exists (
          select 1 from gift_code_redemptions r join gift_codes gc on gc.code = r.code
          where r.status = 'pending' and gc.status = 'active') as work`);
    return res.rows[0]?.work ?? false;
  }

  async finishRow(
    code: string,
    fid: string,
    status: FinalStatus,
    error: string | null,
    attempts: number,
    now: Date,
  ): Promise<void> {
    await this.db
      .update(giftCodeRedemptions)
      .set({ status, lastError: error, attempts, nextAttemptAt: null, updatedAt: now })
      .where(this.pendingRow(code, fid));
  }

  async retryRow(
    code: string,
    fid: string,
    error: string,
    attempts: number,
    at: Date,
    now: Date,
  ): Promise<void> {
    await this.db
      .update(giftCodeRedemptions)
      .set({ lastError: error, attempts, nextAttemptAt: at, updatedAt: now })
      .where(this.pendingRow(code, fid));
  }

  /** A pending row of an account that is no longer eligible goes away; backfill adds it again if it comes back. */
  async dropRow(code: string, fid: string): Promise<void> {
    await this.db.delete(giftCodeRedemptions).where(this.pendingRow(code, fid));
  }

  // Queue

  async queue(): Promise<QueueState> {
    const [row] = await this.db.select().from(giftCodeQueue).where(eq(giftCodeQueue.id, 1));
    return {
      paused: row?.paused ?? false,
      pausedReason: row?.pausedReason ?? null,
      pausedAt: row?.pausedAt ?? null,
      unknownStreak: row?.unknownStreak ?? 0,
      sourceFailures: row?.sourceFailures ?? 0,
    };
  }

  /** True when the queue was running and is now paused. */
  async pause(reason: string, now: Date): Promise<boolean> {
    const set = { paused: true, pausedReason: reason, pausedAt: now };
    const rows = await this.db
      .insert(giftCodeQueue)
      .values({ id: 1, ...set })
      .onConflictDoUpdate({ target: giftCodeQueue.id, set, setWhere: eq(giftCodeQueue.paused, false) })
      .returning({ id: giftCodeQueue.id });
    return rows.length > 0;
  }

  /**
   * True when the queue was paused. A resume is a fresh start: the count of unknown answers, the canary checks and
   * the attempts of every pending account start again from zero.
   */
  async resume(): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .update(giftCodeQueue)
        .set({ paused: false, pausedReason: null, pausedAt: null, unknownStreak: 0 })
        .where(and(eq(giftCodeQueue.id, 1), eq(giftCodeQueue.paused, true)))
        .returning({ id: giftCodeQueue.id });
      if (rows.length === 0) return false;
      await tx
        .update(giftCodes)
        .set({ attempts: 0, nextAttemptAt: null })
        .where(eq(giftCodes.status, 'validating'));
      await tx
        .update(giftCodeRedemptions)
        .set({ attempts: 0, nextAttemptAt: null })
        .where(eq(giftCodeRedemptions.status, 'pending'));
      return true;
    });
  }

  async setUnknownStreak(unknownStreak: number): Promise<void> {
    await this.db
      .insert(giftCodeQueue)
      .values({ id: 1, unknownStreak })
      .onConflictDoUpdate({ target: giftCodeQueue.id, set: { unknownStreak } });
  }

  async setSourceFailures(sourceFailures: number): Promise<void> {
    await this.db
      .insert(giftCodeQueue)
      .values({ id: 1, sourceFailures })
      .onConflictDoUpdate({ target: giftCodeQueue.id, set: { sourceFailures } });
  }

  // Users

  /** The last `limit` codes with a row for one of the user's accounts, newest first, with the counts. */
  async recentForUser(identityId: IdentityId, limit: number): Promise<ProfileCode[]> {
    const res = await this.db.execute<{ code: string; status: string; n: number }>(sql`
      with recent as (
        select gc.code, gc.first_seen_at from gift_codes gc
        where exists (
          select 1 from gift_code_redemptions r join player_accounts pa on pa.fid = r.fid
          where r.code = gc.code and pa.identity_id = ${identityId})
        order by gc.first_seen_at desc, gc.code
        limit ${limit})
      select recent.code, r.status, count(*)::int as n
      from recent
      join gift_code_redemptions r on r.code = recent.code
      join player_accounts pa on pa.fid = r.fid and pa.identity_id = ${identityId}
      group by recent.code, recent.first_seen_at, r.status
      order by recent.first_seen_at desc, recent.code`);
    const byCode = new Map<string, { status: string; n: number }[]>();
    for (const row of res.rows) byCode.set(row.code, [...(byCode.get(row.code) ?? []), row]);
    return [...byCode].map(([code, rows]) => ({ code, counts: toCounts(rows) }));
  }

  /** At least one of the user's accounts has gift codes on. */
  async anyEnabled(identityId: IdentityId): Promise<boolean> {
    const res = await this.db.execute<{ on: boolean }>(sql`
      select exists (
        select 1 from player_accounts where identity_id = ${identityId} and giftcodes_enabled) as on`);
    return res.rows[0]?.on ?? false;
  }

  /** Delete my data and /unregister: the user's rows go, and their id leaves the codes they added. */
  async eraseUser(identityId: IdentityId): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`
        delete from gift_code_redemptions r using player_accounts pa
        where pa.fid = r.fid and pa.identity_id = ${identityId}`);
      await tx.update(giftCodes).set({ addedBy: null }).where(eq(giftCodes.addedBy, identityId));
    });
  }

  private pendingRow(code: string, fid: string) {
    return and(
      eq(giftCodeRedemptions.code, code),
      eq(giftCodeRedemptions.fid, fid),
      eq(giftCodeRedemptions.status, 'pending'),
    );
  }
}

function toCode(row: typeof giftCodes.$inferSelect): GiftCodeRow {
  return {
    code: row.code,
    source: row.source,
    addedBy: row.addedBy,
    status: row.status,
    firstSeenAt: row.firstSeenAt,
    validatedAt: row.validatedAt,
    progressMessageId: row.progressMessageId,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
  };
}

function toTarget(row: TargetRow): TargetAccount {
  return {
    fid: row.fid,
    identityId: row.identity_id,
    discordUserId: row.discord_user_id,
    kind: row.kind,
    nickname: row.nickname,
    kid: row.kid === null ? null : Number(row.kid),
  };
}

function toCounts(rows: readonly { status: string; n: number }[]): RedemptionCounts {
  const counts = Object.fromEntries(REDEMPTION_STATUSES.map((s) => [s, 0])) as RedemptionCounts;
  for (const row of rows) {
    if ((REDEMPTION_STATUSES as readonly string[]).includes(row.status)) {
      counts[row.status as keyof RedemptionCounts] = Number(row.n);
    }
  }
  return counts;
}
