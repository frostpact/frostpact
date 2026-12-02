import { and, desc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import {
  eventOccurrences,
  events,
  giftCodeRedemptions,
  giftCodes,
  identities,
  members,
  playerAccounts,
} from '../../../core/db/schema.ts';
import type { GuildGateway } from '../../../core/gateway/types.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import type { Actor } from '../../../core/permissions.ts';
import { toEvent, toOccurrence } from '../../events/eventRepo.ts';
import type { MemberRow } from '../../members/types.ts';
import type { Alliance as BotAlliance } from '../../structure/allianceRepo.ts';
import type {
  AnswerCounts,
  AttendanceDot,
  GiftCode,
  LeaderItem,
  Overview,
  RedemptionCounts,
  RedemptionStatus,
} from '../api/types.ts';
import {
  attendanceRate,
  cellState,
  indexAttendance,
  lastStates,
  type AttMember,
  type AttOccurrence,
} from '../attendance.ts';
import type { DirectorySnapshot } from '../directory.ts';
import type { ViewScope } from '../scope.ts';
import { manageEvents } from '../verdicts.ts';
import { ActivityReader, latestAudit } from './activity.ts';
import { memberAlerts, needsAttention, recentlyLeft } from './alerts.ts';
import { endedOccurrences, marksOf, rsvpsOf } from './attendanceData.ts';
import { isStalled, toApiEvent, toApiOccurrence, withOpenOccurrence } from './events.ts';
import type { AdminModules } from './me.ts';
import { memberColumns, toBotMember } from './members.ts';
import { displayName, personRef, readPeople, toApiMember, type PeopleDeps } from './people.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const NEXT_EVENTS = 3;
const ACTIVITY_ROWS = 6;
const TOP = 5;
const LOW = 3;
const LOW_MIN_EVENTS = 4;

type AccountRow = typeof playerAccounts.$inferSelect;

export interface OverviewDeps extends PeopleDeps {
  gateway: () => GuildGateway;
  modules: AdminModules;
}

/** The overview, attendance from the RSVPs and the staff's marks. */
export class OverviewReader {
  private readonly db: Db;
  private readonly people: PeopleDeps;
  private readonly gateway: () => GuildGateway;
  private readonly modules: AdminModules;

  constructor(deps: OverviewDeps) {
    this.db = deps.db;
    this.people = { db: deps.db, identities: deps.identities };
    this.gateway = deps.gateway;
    this.modules = deps.modules;
  }

  async read(
    actor: Actor,
    scope: ViewScope,
    alliances: readonly BotAlliance[],
    dir: DirectorySnapshot,
    now: Date,
  ): Promise<Overview> {
    const rows = await this.members(scope);
    const accounts = await this.accounts(rows.map((m) => m.identityId));
    const mainOf = new Map(accounts.filter((a) => a.kind === 'main').map((a) => [a.identityId, a]));
    const nick = (m: MemberRow) =>
      mainOf.get(m.identityId)?.nickname ??
      displayName({ id: m.identityId, discordUserId: m.discordUserId }, dir, null);
    const approved = rows.filter((m) => m.status === 'approved');
    const pending = rows.filter((m) => m.status === 'pending' && m.reviewMessageId !== null);
    const since7 = now.getTime() - 7 * DAY_MS;
    const waiting = pending.map((m) => Math.floor((now.getTime() - m.requestedAt.getTime()) / HOUR_MS));

    const attendance = this.modules.events ? await this.attendance(scope, approved, nick, now) : null;
    const giftcodes = this.modules.giftcodes ? await this.giftCodes(accounts, dir, now) : null;

    return {
      kpis: {
        approved: approved.length,
        newThisWeek: approved.filter((m) => m.approvedAt !== null && m.approvedAt.getTime() >= since7).length,
        pending: pending.length,
        oldestWaitingHours: waiting.length > 0 ? Math.max(...waiting) : null,
        avgRate30: attendance?.avgRate ?? null,
        redeemedThisMonth: giftcodes?.redeemedThisMonth ?? null,
      },
      attention: await this.attention(rows, accounts, alliances, nick, dir, now),
      nextEvents: this.modules.events ? await this.nextEvents(actor, scope, approved, dir, now) : [],
      stalledEvents: this.modules.events ? await this.stalledEvents(actor, scope) : [],
      latestGiftCode: giftcodes?.latest ?? null,
      leaders: attendance?.leaders ?? { top: [], low: [] },
      activity: actor.isAdmin ? await this.activity(scope, dir) : null,
    };
  }

  private async members(scope: ViewScope): Promise<MemberRow[]> {
    if (scope.allianceIds.length === 0) return [];
    const rows = await this.db
      .select(memberColumns)
      .from(members)
      .leftJoin(identities, eq(identities.id, members.identityId))
      .where(inArray(members.allianceId, scope.allianceIds));
    return rows.map(toBotMember);
  }

  private async accounts(ids: IdentityId[]): Promise<AccountRow[]> {
    if (ids.length === 0) return [];
    return this.db.select().from(playerAccounts).where(inArray(playerAccounts.identityId, ids));
  }

  /**
   * Needs attention: the members whose alerts say so (needsAttention, the rule of the members pages too), each with
   * every alert, most urgent first; the most urgent members first.
   */
  private async attention(
    rows: MemberRow[],
    accounts: AccountRow[],
    alliances: readonly BotAlliance[],
    nick: (m: MemberRow) => string,
    dir: DirectorySnapshot,
    now: Date,
  ): Promise<Overview['attention']> {
    const leftAt = await recentlyLeft(this.db, now);
    const urgency = ['waiting', 'mismatch', 'left'];
    const found: { m: MemberRow; mine: AccountRow[]; alerts: Overview['attention'][number]['alerts'] }[] = [];
    for (const m of rows) {
      const mine = accounts.filter((a) => a.identityId === m.identityId);
      const alerts = memberAlerts({
        member: m,
        accounts: mine,
        alliance: alliances.find((a) => a.id === m.allianceId),
        leftAt: leftAt.get(m.identityId),
        giftcodes: this.modules.giftcodeRedeem,
        now,
      });
      if (needsAttention(alerts)) found.push({ m, mine, alerts });
    }
    const people = await readPeople(
      this.people,
      found.map((f) => f.m.approvedBy),
    );
    const items: (Overview['attention'][number] & { weight: number })[] = [];
    for (const { m, mine, alerts } of found) {
      const main = mine.find((a) => a.kind === 'main');
      items.push({
        member: toApiMember(m, dir, main?.nickname ?? null, people),
        nickname: nick(m),
        allianceId: String(m.allianceId),
        alerts,
        weight: Math.min(...alerts.map((a) => urgency.indexOf(a.kind)).filter((w) => w >= 0)),
      });
    }
    items.sort(
      (a, b) =>
        a.weight - b.weight || b.alerts.length - a.alerts.length || a.nickname.localeCompare(b.nickname),
    );
    return items.map(({ weight: _weight, ...item }) => item);
  }

  /** Rates of the last 30 days and the last 8 ended occurrences per member, from the RSVPs and the marks. */
  private async attendance(
    scope: ViewScope,
    approved: MemberRow[],
    nick: (m: MemberRow) => string,
    now: Date,
  ): Promise<{ avgRate: number | null; leaders: Overview['leaders'] }> {
    const since30 = new Date(now.getTime() - 30 * DAY_MS);
    const ended = await endedOccurrences(this.db, scope, since30);
    const ids = ended.map((o) => o.id);
    const [rsvps, marks] = await Promise.all([rsvpsOf(this.db, ids), marksOf(this.db, ids)]);
    const idx = indexAttendance(rsvps, marks);
    const names = new Map(ended.map((o) => [o.id, o.name]));
    const leaders: LeaderItem[] = [];
    for (const m of approved) {
      const member = attMember(m);
      const rate = attendanceRate(member, ended, idx, since30);
      if (rate === null) continue;
      const dots: AttendanceDot[] = lastStates(member, ended, idx).map(({ occurrence, state }) => ({
        occurrenceId: String(occurrence.id),
        eventId: String(occurrence.eventId),
        eventName: names.get(occurrence.id) ?? 'Event',
        startsAt: occurrence.startsAt.toISOString(),
        state,
      }));
      leaders.push({
        memberId: m.identityId,
        nickname: nick(m),
        rate: rate.rate,
        eligible: rate.eligible,
        dots,
      });
    }
    const avgRate = leaders.length > 0 ? leaders.reduce((n, l) => n + l.rate, 0) / leaders.length : null;
    const byName = (a: LeaderItem, b: LeaderItem) => a.nickname.localeCompare(b.nickname);
    const top = [...leaders]
      .sort((a, b) => b.rate - a.rate || b.eligible - a.eligible || byName(a, b))
      .slice(0, TOP);
    const topIds = new Set(top.map((t) => t.memberId));
    const low = leaders
      .filter((l) => l.eligible >= LOW_MIN_EVENTS && !topIds.has(l.memberId))
      .sort((a, b) => a.rate - b.rate || byName(a, b))
      .slice(0, LOW);
    return { avgRate, leaders: { top, low } };
  }

  /** The stalled series of the scope (and the state events) that the staff member manages: they can fix them. */
  private async stalledEvents(actor: Actor, scope: ViewScope): Promise<Overview['stalledEvents']> {
    const ofScope =
      scope.allianceIds.length > 0
        ? or(isNull(events.allianceId), inArray(events.allianceId, scope.allianceIds))
        : isNull(events.allianceId);
    const rows = (
      await this.db
        .select()
        .from(events)
        .where(and(eq(events.status, 'active'), ofScope))
    )
      .map(toEvent)
      .filter((e) => manageEvents(actor, e.allianceId).ok);
    const queued = await withOpenOccurrence(
      this.db,
      rows.map((e) => e.id),
    );
    return rows
      .filter((e) => isStalled(e, queued.has(e.id)))
      .map((e) => ({
        id: String(e.id),
        name: e.name,
        emoji: e.emoji,
        allianceId: e.allianceId === null ? null : String(e.allianceId),
      }));
  }

  /** The next 3 occurrences not ended yet, of active events of the scope and state events, with the answers. */
  private async nextEvents(
    actor: Actor,
    scope: ViewScope,
    approved: MemberRow[],
    dir: DirectorySnapshot,
    now: Date,
  ): Promise<Overview['nextEvents']> {
    const ofScope =
      scope.allianceIds.length > 0
        ? or(isNull(events.allianceId), inArray(events.allianceId, scope.allianceIds))
        : isNull(events.allianceId);
    const rows = await this.db
      .select({ occurrence: eventOccurrences, event: events })
      .from(eventOccurrences)
      .innerJoin(events, eq(events.id, eventOccurrences.eventId))
      .where(
        and(
          eq(events.status, 'active'),
          ofScope,
          inArray(eventOccurrences.status, ['scheduled', 'posted']),
          sql`${eventOccurrences.startsAt} + make_interval(mins => ${events.durationMinutes}) > ${now}`,
        ),
      )
      .orderBy(eventOccurrences.startsAt)
      .limit(NEXT_EVENTS);
    const idx = indexAttendance(
      await rsvpsOf(
        this.db,
        rows.map((r) => r.occurrence.id),
      ),
    );
    const authors = await readPeople(
      this.people,
      rows.map((r) => r.event.createdBy),
    );
    const result: Overview['nextEvents'] = [];
    for (const { occurrence, event } of rows) {
      const counts: AnswerCounts = { going: 0, maybe: 0, notgoing: 0, noanswer: 0 };
      const occ: AttOccurrence = { ...occurrence, allianceId: event.allianceId };
      for (const m of approved) {
        if (event.allianceId !== null && m.allianceId !== event.allianceId) continue;
        const state = cellState(attMember(m), occ, idx);
        if (state === 'going' || state === 'maybe' || state === 'notgoing' || state === 'noanswer')
          counts[state]++;
      }
      const bot = toEvent(event);
      result.push({
        event: await toApiEvent({ event: bot, createdAt: event.createdAt }, dir, this.gateway, authors),
        occurrence: toApiOccurrence(bot, toOccurrence(occurrence)),
        counts,
        // State events too: every R4/R5 opens them, read-only.
        linked: true,
      });
    }
    return result;
  }

  /** The newest code with the redemptions of the accounts in scope, and the 3 before it. */
  private async giftCodes(
    accounts: AccountRow[],
    dir: DirectorySnapshot,
    now: Date,
  ): Promise<{ latest: Overview['latestGiftCode']; redeemedThisMonth: number }> {
    const fids = accounts.map((a) => a.fid);
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const redeemedThisMonth =
      fids.length === 0
        ? 0
        : await this.db.$count(
            giftCodeRedemptions,
            and(
              eq(giftCodeRedemptions.status, 'success'),
              gte(giftCodeRedemptions.updatedAt, monthStart),
              inArray(giftCodeRedemptions.fid, fids),
            ),
          );
    const codes = await this.db.select().from(giftCodes).orderBy(desc(giftCodes.firstSeenAt)).limit(4);
    const [latest, ...previous] = codes;
    if (!latest) return { latest: null, redeemedThisMonth };
    const rows = await this.db
      .select({
        code: giftCodeRedemptions.code,
        fid: giftCodeRedemptions.fid,
        status: giftCodeRedemptions.status,
      })
      .from(giftCodeRedemptions)
      .where(
        inArray(
          giftCodeRedemptions.code,
          codes.map((c) => c.code),
        ),
      );
    const mine = new Set(fids);
    const counts: RedemptionCounts = {
      pending: 0,
      success: 0,
      already_claimed: 0,
      failed: 0,
      skipped: 0,
      total: 0,
    };
    let hidden = 0;
    for (const r of rows.filter((x) => x.code === latest.code)) {
      if (!mine.has(r.fid)) {
        hidden++;
        continue;
      }
      counts[r.status as RedemptionStatus]++;
      counts.total++;
    }
    const code: GiftCode = {
      code: latest.code,
      source: latest.source,
      addedBy:
        latest.addedBy === null
          ? null
          : personRef(latest.addedBy, await readPeople(this.people, [latest.addedBy]), dir),
      status: latest.status,
      firstSeenAt: latest.firstSeenAt.toISOString(),
      validatedAt: latest.validatedAt?.toISOString() ?? null,
      counts,
      hidden,
    };
    return {
      latest: {
        code,
        previous: previous.map((p) => ({
          code: p.code,
          redeemed: rows.filter((r) => r.code === p.code && r.status === 'success' && mine.has(r.fid)).length,
        })),
      },
      redeemedThisMonth,
    };
  }

  /** The newest rows of the whole log, linked to the members of the scope. */
  private async activity(scope: ViewScope, dir: DirectorySnapshot): Promise<Overview['activity']> {
    const rows = await latestAudit(this.db, ACTIVITY_ROWS);
    return new ActivityReader(this.people).entries(rows, { all: false, allianceIds: scope.allianceIds }, dir);
  }
}

function attMember(m: MemberRow): AttMember {
  return { id: m.identityId, allianceId: m.allianceId, status: m.status, approvedAt: m.approvedAt };
}
