import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../../../core/db/client.ts';
import {
  giftCodeRedemptions,
  giftCodes,
  identities,
  jobs,
  members,
  playerAccounts,
} from '../../../core/db/schema.ts';
import { plainText } from '../../../core/web/errors.ts';
import { GiftCodeRepo } from '../../giftcodes/giftCodeRepo.ts';
import { POLL_JOB } from '../../giftcodes/giftCodeService.ts';
import { REDEMPTION_STATUSES, type GiftCodeRow } from '../../giftcodes/types.ts';
import type { Alliance as BotAlliance } from '../../structure/allianceRepo.ts';
import type {
  GiftCode,
  GiftCodeDetail,
  GiftCodeList,
  GiftCodeQueue,
  RedemptionCounts,
  RedemptionRow,
} from '../api/types.ts';
import type { DirectorySnapshot } from '../directory.ts';
import { inScope, type ViewScope } from '../scope.ts';
import { personRef, readPeople, textNames, type People, type PeopleDeps } from './people.ts';

/** The main account of the owner of an account of a redemption: it names the member of a farm. */
const mainAccounts = alias(playerAccounts, 'main_accounts');

const emptyCounts = (): RedemptionCounts => ({
  pending: 0,
  success: 0,
  already_claimed: 0,
  failed: 0,
  skipped: 0,
  total: 0,
});

/** The tags of the alliances an R4/R5 sees; null for the Admin, who sees every account. */
function scopeTag(scope: ViewScope, alliances: readonly BotAlliance[]): string | null {
  if (scope.all) return null;
  return alliances
    .filter((a) => scope.allianceIds.includes(a.id))
    .map((a) => a.tag)
    .join(', ');
}

/**
 * Every code, shared by the alliances; the results of the accounts in scope
 * only (R4/R5: the accounts of their alliance's members), with the number of the others hidden. The queue as the
 * bot keeps it, and the next read of the source from its job (never max(done_at) of jobs).
 */
export class GiftCodesReader {
  private readonly db: Db;
  private readonly people: PeopleDeps;
  private readonly repo: GiftCodeRepo;

  constructor(deps: PeopleDeps) {
    this.db = deps.db;
    this.people = { db: deps.db, identities: deps.identities };
    this.repo = new GiftCodeRepo(deps.db);
  }

  /** Who added these codes (readPeople), for apiCode. */
  addedBy(rows: readonly Pick<GiftCodeRow, 'addedBy'>[]): Promise<People> {
    return readPeople(
      this.people,
      rows.map((r) => r.addedBy),
    );
  }

  async queue(dir: DirectorySnapshot): Promise<GiftCodeQueue> {
    const q = await this.repo.queue();
    const [poll] = await this.db
      .select({ runAt: jobs.runAt })
      .from(jobs)
      .where(and(eq(jobs.dedupeKey, POLL_JOB), isNull(jobs.doneAt)));
    return {
      paused: q.paused,
      pausedAt: q.pausedAt?.toISOString() ?? null,
      // "paused by <@id>: note" with the name of the server.
      pausedReason: q.pausedReason === null ? null : plainText(q.pausedReason, textNames(dir)),
      sourceFailures: q.sourceFailures,
      nextSourceReadAt: poll?.runAt.toISOString() ?? null,
    };
  }

  /** Every code, newest first, with the results of the accounts in scope. */
  async list(
    scope: ViewScope,
    alliances: readonly BotAlliance[],
    dir: DirectorySnapshot,
  ): Promise<GiftCodeList> {
    const codes = await this.db.select().from(giftCodes).orderBy(desc(giftCodes.firstSeenAt), giftCodes.code);
    const counted = await this.counts(scope);
    const people = await this.addedBy(codes);
    return {
      codes: codes.map((row) => this.apiCode(row, counted.get(row.code), dir, people)),
      queue: await this.queue(dir),
      scopeTag: scopeTag(scope, alliances),
    };
  }

  /** One code (letter case as typed, or the newest code equal but for it) and the results in scope. */
  async detail(code: string, scope: ViewScope, dir: DirectorySnapshot): Promise<GiftCodeDetail | null> {
    const [row] = await this.db
      .select()
      .from(giftCodes)
      .where(sql`lower(${giftCodes.code}) = lower(${code})`)
      .orderBy(sql`${giftCodes.code} = ${code} desc`, desc(giftCodes.firstSeenAt))
      .limit(1);
    if (!row) return null;
    const rows = await this.db
      .select({
        fid: giftCodeRedemptions.fid,
        status: giftCodeRedemptions.status,
        attempts: giftCodeRedemptions.attempts,
        lastError: giftCodeRedemptions.lastError,
        updatedAt: giftCodeRedemptions.updatedAt,
        kind: playerAccounts.kind,
        nickname: playerAccounts.nickname,
        mainNickname: mainAccounts.nickname,
        identityId: playerAccounts.identityId,
        discordUserId: identities.discordUserId,
        allianceId: members.allianceId,
      })
      .from(giftCodeRedemptions)
      .innerJoin(playerAccounts, eq(playerAccounts.fid, giftCodeRedemptions.fid))
      .innerJoin(members, eq(members.identityId, playerAccounts.identityId))
      .leftJoin(identities, eq(identities.id, playerAccounts.identityId))
      .leftJoin(
        mainAccounts,
        and(eq(mainAccounts.identityId, playerAccounts.identityId), eq(mainAccounts.kind, 'main')),
      )
      .where(eq(giftCodeRedemptions.code, row.code))
      .orderBy(desc(giftCodeRedemptions.updatedAt), giftCodeRedemptions.fid);
    const redemptions: RedemptionRow[] = rows
      .filter((r) => inScope(scope, r.allianceId))
      .map((r) => ({
        fid: r.fid,
        accountKind: r.kind,
        nickname: r.nickname,
        memberId: r.identityId,
        // The server name, else the main nickname of the owner (who left the server, a member without Discord, a farm).
        memberName:
          (r.discordUserId === null ? null : dir.name(r.discordUserId)) ?? r.mainNickname ?? r.nickname,
        allianceId: String(r.allianceId),
        status: r.status,
        attempts: r.attempts,
        lastError: r.lastError,
        updatedAt: r.updatedAt.toISOString(),
      }));
    return {
      code: this.apiCode(
        row,
        (await this.counts(scope, row.code)).get(row.code),
        dir,
        await this.addedBy([row]),
      ),
      redemptions,
      queue: await this.queue(dir),
    };
  }

  /** A code of the bot as the API shows it; `people` has who added it (addedBy). */
  apiCode(
    row: Pick<GiftCodeRow, 'code' | 'source' | 'addedBy' | 'status' | 'firstSeenAt' | 'validatedAt'>,
    counted: { counts: RedemptionCounts; hidden: number } | undefined,
    dir: DirectorySnapshot,
    people: People,
  ): GiftCode {
    return {
      code: row.code,
      source: row.source,
      addedBy: row.addedBy === null ? null : personRef(row.addedBy, people, dir),
      status: row.status,
      firstSeenAt: row.firstSeenAt.toISOString(),
      validatedAt: row.validatedAt?.toISOString() ?? null,
      counts: counted?.counts ?? emptyCounts(),
      hidden: counted?.hidden ?? 0,
    };
  }

  /** The results of each code (PK (code, fid)) by the alliance of the account's member: in scope, or hidden. */
  private async counts(
    scope: ViewScope,
    code?: string,
  ): Promise<Map<string, { counts: RedemptionCounts; hidden: number }>> {
    const rows = await this.db
      .select({
        code: giftCodeRedemptions.code,
        status: giftCodeRedemptions.status,
        allianceId: members.allianceId,
        n: sql<number>`count(*)::int`,
      })
      .from(giftCodeRedemptions)
      .leftJoin(playerAccounts, eq(playerAccounts.fid, giftCodeRedemptions.fid))
      .leftJoin(members, eq(members.identityId, playerAccounts.identityId))
      .where(code === undefined ? undefined : eq(giftCodeRedemptions.code, code))
      .groupBy(giftCodeRedemptions.code, giftCodeRedemptions.status, members.allianceId);
    const out = new Map<string, { counts: RedemptionCounts; hidden: number }>();
    for (const r of rows) {
      const entry = out.get(r.code) ?? { counts: emptyCounts(), hidden: 0 };
      out.set(r.code, entry);
      if (r.allianceId === null || !inScope(scope, r.allianceId)) {
        entry.hidden += r.n;
        continue;
      }
      if ((REDEMPTION_STATUSES as readonly string[]).includes(r.status)) entry.counts[r.status] += r.n;
      entry.counts.total += r.n;
    }
    return out;
  }
}
