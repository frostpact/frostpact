import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { auditLog, identities, members, playerAccounts } from '../../../core/db/schema.ts';
import { mention } from '../../../core/identity/types.ts';
import { rankLevel, type Actor } from '../../../core/permissions.ts';
import { personOfMember } from '../../members/deps.ts';
import { reviewFlags } from '../../members/rules.ts';
import { membersStrings } from '../../members/strings.ts';
import type { MemberRow as BotMember, MemberStatus } from '../../members/types.ts';
import type { Alliance as BotAlliance } from '../../structure/allianceRepo.ts';
import type {
  MemberDetail,
  MemberPill,
  MemberRow,
  MembersPage,
  MemberSort,
  MemberStatusFilter,
  PlayerAccount,
  SortDir,
} from '../api/types.ts';
import { attendanceRate, indexAttendance, lastStates, type AttendanceIndex } from '../attendance.ts';
import type { DirectorySnapshot } from '../directory.ts';
import { staffScope, type ViewScope } from '../scope.ts';
import { memberActions } from '../verdicts.ts';
import { ActivityReader } from './activity.ts';
import { memberAlerts, needsAttention, recentlyLeft } from './alerts.ts';
import { endedOccurrences, type EndedOccurrence } from './attendanceData.ts';
import {
  attendanceIndexOf,
  attMember,
  DETAIL_ROWS,
  dotOf,
  memberAttendance,
  memberGiftCodes,
} from './memberData.ts';
import type { AdminModules } from './me.ts';
import { readPeople, toApiMember, type PeopleDeps } from './people.ts';

const DAY_MS = 86_400_000;
const PILLS: readonly MemberPill[] = [
  'all',
  'R1',
  'R2',
  'R3',
  'R4',
  'R5',
  'attention',
  'giftoff',
  'farms',
  'manual',
  'returning',
];

type AccountRow = typeof playerAccounts.$inferSelect;

/** The query of the members list, with the defaults of api/schemas.ts already applied. */
export interface MembersListQuery {
  status: MemberStatusFilter;
  q?: string | undefined;
  filter: MemberPill;
  sort: MemberSort;
  dir: SortDir;
}

interface Built {
  row: MemberRow;
  /** Nickname, Discord names, nicknames and Player IDs of the accounts, folded for the search. */
  search: string;
  main: AccountRow | undefined;
  accounts: AccountRow[];
}

/** Lower case without accents, as the search. */
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** The flags of the review card without the leading ⚠️ / ℹ️: the panel draws its own icon. */
export const flagText = (flag: string) => flag.replace(/^[⚠ℹ]️?\s*/u, '');
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** A game account as the API shows it: `state` is the kid of the bot. */
export function toApiAccount(a: AccountRow): PlayerAccount {
  return {
    fid: a.fid,
    kind: a.kind,
    nickname: a.nickname,
    furnaceLevel: a.furnaceLevel,
    state: a.kid,
    dataSource: a.dataSource,
    ingameAllianceTag: a.ingameAllianceTag,
    ingameRank: a.ingameRank,
    allianceMismatchDays: a.allianceMismatchDays,
    lastSyncedAt: a.lastSyncedAt?.toISOString() ?? null,
    giftcodesEnabled: a.giftcodesEnabled,
  };
}

/** The columns of a member row with the snowflake of the identity (null without Discord), for toBotMember. */
export const memberColumns = { m: members, discordUserId: identities.discordUserId };

/** A row of the members table as the members services read it (MemberRepo), with the snowflake of the identity. */
export function toBotMember(r: { m: typeof members.$inferSelect; discordUserId: string | null }): BotMember {
  const { m } = r;
  return {
    identityId: m.identityId,
    discordUserId: r.discordUserId,
    allianceId: m.allianceId,
    rank: m.rank,
    status: m.status,
    reviewMessageId: m.reviewMessageId,
    requestedAt: m.requestedAt,
    approvedBy: m.approvedBy,
    approvedAt: m.approvedAt,
    rejectedReason: m.rejectedReason,
    rejectedAt: m.rejectedAt,
    previouslyApproved: m.previouslyApproved,
  };
}

/** The pills of the members list. */
export function pillMatch(pill: MemberPill, r: MemberRow): boolean {
  switch (pill) {
    case 'all':
      return true;
    case 'attention':
      return r.attention;
    case 'giftoff':
      return r.giftTotal > 0 && r.giftOn < r.giftTotal;
    case 'farms':
      return r.farms.length > 0;
    case 'manual':
      return r.alerts.some((a) => a.kind === 'manual');
    case 'returning':
      return r.member.previouslyApproved;
    default:
      return r.member.rank === pill;
  }
}

function sortValue(key: MemberSort, r: MemberRow): number | string {
  switch (key) {
    case 'member':
      return r.nickname;
    case 'rank':
      return rankLevel(r.member.rank);
    case 'furnace':
      return r.main?.furnaceLevel ?? -1;
    case 'attendance':
      return r.rate30 ?? -1;
    case 'joined':
      return r.member.approvedAt ?? '';
  }
}

/** The order: the key, then higher rank, higher furnace, nickname. */
export function sortRows<T extends { row: MemberRow }>(
  rows: readonly T[],
  key: MemberSort,
  dir: SortDir,
): T[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort(({ row: a }, { row: b }) => {
    const va = sortValue(key, a);
    const vb = sortValue(key, b);
    const c =
      typeof va === 'number' && typeof vb === 'number' ? va - vb : collator.compare(String(va), String(vb));
    if (c !== 0) return c * sign;
    return (
      rankLevel(b.member.rank) - rankLevel(a.member.rank) ||
      (b.main?.furnaceLevel ?? -1) - (a.main?.furnaceLevel ?? -1) ||
      collator.compare(a.nickname, b.nickname)
    );
  });
}

/**
 * The members of the alliances in scope with their accounts, the dots of
 * the last 8 events and the 30-day rate from the RSVPs and the staff's marks, the alerts (the rule of the Overview)
 * and the verdicts of each row; filters, pills and order, on the server. 7–8 queries for the whole
 * page.
 */
export class MembersReader {
  private readonly db: Db;
  private readonly people: PeopleDeps;
  private readonly modules: AdminModules;

  constructor(deps: PeopleDeps & { modules: AdminModules }) {
    this.db = deps.db;
    this.people = { db: deps.db, identities: deps.identities };
    this.modules = deps.modules;
  }

  async list(
    actor: Actor,
    scope: ViewScope,
    alliances: readonly BotAlliance[],
    query: MembersListQuery,
    dir: DirectorySnapshot,
    now: Date,
  ): Promise<MembersPage> {
    const rows = await this.membersOf(scope.allianceIds);
    const built = await this.build(actor, rows, scope.allianceIds, alliances, dir, now);
    const q = fold(query.q?.trim() ?? '');
    const base = built.filter(
      (b) =>
        (query.status === 'any' || b.row.member.status === query.status) &&
        (q === '' || b.search.includes(q)),
    );
    const counts = Object.fromEntries(
      PILLS.map((p) => [p, base.filter((b) => pillMatch(p, b.row)).length]),
    ) as Record<MemberPill, number>;
    const shown = sortRows(
      base.filter((b) => pillMatch(query.filter, b.row)),
      query.sort,
      query.dir,
    );
    const approved = built.filter((b) => b.row.member.status === 'approved').map((b) => b.row);
    const rates = approved.map((r) => r.rate30).filter((r): r is number => r !== null);
    const synced = built
      .map((b) => b.row.main?.lastSyncedAt ?? null)
      .filter((at): at is string => at !== null)
      .sort();
    return {
      rows: shown.map((b) => b.row),
      counts,
      summary: {
        approved: approved.length,
        // Every status, as Needs attention of the Overview: requests waiting and members who just left too.
        attention: built.filter((b) => b.row.attention).length,
        giftOff: approved.filter((r) => pillMatch('giftoff', r)).length,
        avgRate30: rates.length > 0 ? rates.reduce((n, r) => n + r, 0) / rates.length : null,
        lastSyncAt: synced.at(-1) ?? null,
      },
    };
  }

  /** One member's page; the caller checked that the member is in the actor's scope. */
  async detail(
    actor: Actor,
    member: BotMember,
    alliances: readonly BotAlliance[],
    dir: DirectorySnapshot,
    now: Date,
  ): Promise<MemberDetail> {
    const [built] = await this.build(actor, [member], [member.allianceId], alliances, dir, now);
    if (!built) throw new Error(`member ${member.identityId} could not be read`);
    const alliance = alliances.find((a) => a.id === member.allianceId);
    const flags =
      alliance && built.main
        ? reviewFlags({
            allianceTag: alliance.tag,
            allianceKid: alliance.kid,
            account: built.main,
            previouslyApproved: member.previouslyApproved,
            portal: member.discordUserId === null,
          })
        : member.previouslyApproved
          ? [membersStrings.flagReturning]
          : [];
    const target = mention(personOfMember(member));
    return {
      row: built.row,
      flags: flags.map(flagText),
      leftAt: member.status === 'left' ? await this.leftAt(target) : null,
      attendance: this.modules.events
        ? await memberAttendance(this.db, member, now)
        : { dots: [], rate30: null, rate8w: null },
      giftCodes: this.modules.giftcodes
        ? await memberGiftCodes(
            this.db,
            built.accounts.map((a) => a.fid),
          )
        : null,
      // The rows of the alliances the staff member sees: an R4 sees the member's history in
      // their alliance, not the rows of another alliance nor those without one.
      activity: await new ActivityReader(this.people).ofMember(
        personOfMember(member),
        staffScope(actor, alliances),
        alliances,
        dir,
        DETAIL_ROWS,
      ),
    };
  }

  private async membersOf(allianceIds: readonly number[]): Promise<BotMember[]> {
    if (allianceIds.length === 0) return [];
    const rows = await this.db
      .select(memberColumns)
      .from(members)
      .leftJoin(identities, eq(identities.id, members.identityId))
      .where(inArray(members.allianceId, [...allianceIds]));
    return rows.map(toBotMember);
  }

  /** The rows of the members: accounts, dots, rate, alerts and verdicts. */
  private async build(
    actor: Actor,
    rows: readonly BotMember[],
    allianceIds: readonly number[],
    alliances: readonly BotAlliance[],
    dir: DirectorySnapshot,
    now: Date,
  ): Promise<Built[]> {
    if (rows.length === 0) return [];
    const accounts = await this.db
      .select()
      .from(playerAccounts)
      .where(
        inArray(
          playerAccounts.identityId,
          rows.map((m) => m.identityId),
        ),
      );
    const people = await readPeople(
      this.people,
      rows.map((m) => m.approvedBy),
    );
    const since30 = new Date(now.getTime() - 30 * DAY_MS);
    let ended: EndedOccurrence[] = [];
    let idx: AttendanceIndex = indexAttendance([]);
    if (this.modules.events) {
      ended = await endedOccurrences(this.db, { all: false, allianceIds: [...allianceIds] }, since30);
      idx = await attendanceIndexOf(this.db, ended);
    }
    const leftAt = await recentlyLeft(this.db, now);
    const byId = new Map(ended.map((o) => [o.id, o]));
    const active = alliances.filter((a) => a.status === 'active').map((a) => a.id);
    return rows.map((m) => {
      const mine = accounts
        .filter((a) => a.identityId === m.identityId)
        .sort((a, b) => (a.kind === b.kind ? a.fid.localeCompare(b.fid) : a.kind === 'main' ? -1 : 1));
      const main = mine.find((a) => a.kind === 'main');
      const farms = mine.filter((a) => a.kind === 'farm');
      const member = toApiMember(m, dir, main?.nickname ?? null, people);
      const nickname = main?.nickname ?? member.discordName;
      const att = attMember(m);
      const last = lastStates(att, ended, idx).map(({ occurrence, state }) => {
        const o = byId.get(occurrence.id);
        return o ? dotOf(o, state) : dotOf({ ...occurrence, name: 'Event' }, state);
      });
      const rate = attendanceRate(att, ended, idx, since30)?.rate ?? null;
      const giftOn = mine.filter((a) => a.giftcodesEnabled).length;
      const alerts = memberAlerts({
        member: m,
        accounts: mine,
        alliance: alliances.find((a) => a.id === m.allianceId),
        leftAt: leftAt.get(m.identityId),
        giftcodes: this.modules.giftcodeRedeem,
        now,
      });
      const username = m.discordUserId === null ? '' : (dir.get(m.discordUserId)?.username ?? '');
      return {
        row: {
          member,
          nickname,
          main: main ? toApiAccount(main) : null,
          farms: farms.map(toApiAccount),
          giftOn,
          giftTotal: mine.length,
          last,
          rate30: rate,
          alerts,
          attention: needsAttention(alerts),
          actions: memberActions(actor, m, {
            nickname,
            inServer: member.inServer,
            activeAllianceIds: active,
          }),
        },
        search: fold(
          [nickname, member.discordName, username, ...mine.map((a) => `${a.nickname} ${a.fid}`)].join(' '),
        ),
        main,
        accounts: mine,
      };
    });
  }

  /** When the member stopped being a member: the newest member.left or member.removed (index audit_log_target_at). */
  private async leftAt(target: string): Promise<string | null> {
    const [row] = await this.db
      .select({ at: auditLog.at })
      .from(auditLog)
      .where(and(eq(auditLog.target, target), inArray(auditLog.action, ['member.left', 'member.removed'])))
      .orderBy(desc(auditLog.at))
      .limit(1);
    return row?.at.toISOString() ?? null;
  }
}

/** The status of each Discord user who has a registration, by snowflake (who is already a member). */
export async function memberStatuses(
  db: Db,
  discordUserIds: readonly string[],
): Promise<Map<string, MemberStatus>> {
  if (discordUserIds.length === 0) return new Map();
  const rows = await db
    .select({ discordUserId: identities.discordUserId, status: members.status })
    .from(members)
    .innerJoin(identities, eq(identities.id, members.identityId))
    .where(inArray(identities.discordUserId, [...discordUserIds]));
  return new Map(rows.flatMap((r) => (r.discordUserId === null ? [] : [[r.discordUserId, r.status]])));
}
