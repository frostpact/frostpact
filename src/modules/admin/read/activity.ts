import {
  and,
  desc,
  eq,
  getTableColumns,
  ilike,
  inArray,
  isNull,
  lt,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { auditLog, identities, members, playerAccounts } from '../../../core/db/schema.ts';
import { mention, type IdentityId, type Person } from '../../../core/identity/types.ts';
import type { PersonRef } from '../../../core/web/apiTypes.ts';
import { plainText } from '../../../core/web/errors.ts';
import type { Alliance as BotAlliance } from '../../structure/allianceRepo.ts';
import type { ActivityEntry, ActivityGroup, ActivityPage } from '../api/types.ts';
import type { DirectorySnapshot } from '../directory.ts';
import type { ViewScope } from '../scope.ts';
import {
  personRef,
  portalIds,
  readPeople,
  rowTexts,
  targetIdentities,
  textNames,
  type People,
  type PeopleDeps,
} from './people.ts';

type AuditRow = typeof auditLog.$inferSelect;

/**
 * An audit row for the web: plain target and text of the details, `via` apart.
 * `members` gives the member a target is about (`<@…>` or `<portal:…>`), when it is one the staff member can open.
 */
export function toActivityEntry(
  row: AuditRow,
  dir: DirectorySnapshot,
  people: People,
  members: ReadonlyMap<string, IdentityId>,
): ActivityEntry {
  const names = textNames(dir, people);
  const details: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(row.details)) {
    if (k === 'via') continue;
    // Text as the target: a reason or a member can hold a mention (`<@…>`, `<portal:…>`) or markdown of Discord.
    if (typeof v === 'string') details[k] = plainText(v, names);
    else if (typeof v === 'number' || typeof v === 'boolean') details[k] = v;
  }
  return {
    id: String(row.id),
    at: row.at.toISOString(),
    actor: personRef(row.actorId, people, dir),
    action: row.action,
    targetText: plainText(row.target, names),
    targetMemberId: members.get(row.target) ?? null,
    allianceId: row.allianceId === null ? null : String(row.allianceId),
    details,
    via: row.details.via === 'panel' || row.details.via === 'portal' ? row.details.via : 'discord',
  };
}

/** The newest rows of the whole log (index audit_log_at). */
export async function latestAudit(db: Db, limit: number): Promise<AuditRow[]> {
  return db.select().from(auditLog).orderBy(desc(auditLog.at), desc(auditLog.id)).limit(limit);
}

/**
 * The rows of the log a staff member sees: an Admin every row; R4 and R5 the rows of their
 * alliance and the transfers into it (`details.to` is the tag the member joined). The rows without an alliance (the
 * whole server, and every row written before the migration 0011) are the Admins'. Undefined: no condition.
 */
export function visibleRows(scope: ViewScope, alliances: readonly BotAlliance[]): SQL | undefined {
  if (scope.all) return undefined;
  if (scope.allianceIds.length === 0) return sql`false`;
  const tags = alliances.filter((a) => scope.allianceIds.includes(a.id)).map((a) => a.tag);
  return or(
    inArray(auditLog.allianceId, scope.allianceIds),
    and(eq(auditLog.action, 'member.transferred'), inArray(sql`${auditLog.details}->>'to'`, tags)),
  );
}

/** The groups of Activity by the prefix of the action; every other one is system. */
const PREFIX: Record<Exclude<ActivityGroup, 'system'>, readonly string[]> = {
  // The portal actions (a link, a Discord link, a sign-out, a chat message) are about members.
  members: ['member', 'portal', 'chat'],
  events: ['event'],
  giftcodes: ['giftcode'],
  donations: ['donations'],
  alliances: ['alliance'],
};
export const ACTIVITY_GROUPS: readonly ActivityGroup[] = [
  'members',
  'events',
  'giftcodes',
  'donations',
  'alliances',
  'system',
];
const prefixOf = sql<string>`split_part(${auditLog.action}, '.', 1)`;

function groupIs(group: ActivityGroup): SQL {
  return group === 'system'
    ? notInArray(prefixOf, Object.values(PREFIX).flat())
    : inArray(prefixOf, [...PREFIX[group]]);
}

export function groupOf(action: string): ActivityGroup {
  const prefix = action.split('.')[0];
  return (
    ACTIVITY_GROUPS.find((g) => g !== 'system' && prefix !== undefined && PREFIX[g].includes(prefix)) ??
    'system'
  );
}

/**
 * The position of a row in the log, newest first: the cursor of a page. `at` is the time of the
 * row to the microsecond, as Postgres keeps it (`2026-11-24T14:00:00.123456Z`): a Date stops at the millisecond, and a
 * row a few microseconds before the last one of a page, in the same millisecond, would never be shown.
 */
export interface ActivityCursor {
  at: string;
  id: number;
}

/** The exact time of a row, in UTC with the microseconds: what the cursor carries. */
const exactAt = sql<string>`to_char(${auditLog.at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const EXACT_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

export function encodeCursor(c: ActivityCursor): string {
  return Buffer.from(`${c.at}|${c.id}`).toString('base64url');
}

export function decodeCursor(text: string): ActivityCursor | null {
  const [at = '', id = '', ...rest] = Buffer.from(text, 'base64url').toString().split('|');
  if (rest.length > 0 || !EXACT_AT.test(at) || !/^\d{1,18}$/.test(id)) return null;
  // A day that does not exist (2026-02-30) is not a time of the log: Date moves it, Postgres refuses it. The year 0
  // neither: Date takes it, Postgres has no year 0 (date/time field value out of range).
  if (at.startsWith('0000')) return null;
  const ms = Date.parse(`${at.slice(0, 23)}Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 23) !== at.slice(0, 23)) return null;
  return { at, id: Number(id) };
}

/** The rows after the cursor, newest first: (at, id) < (cursor), the time compared to the microsecond. */
function olderThan(c: ActivityCursor): SQL | undefined {
  const at = sql`${c.at}::timestamptz`;
  return or(lt(auditLog.at, at), and(eq(auditLog.at, at), lt(auditLog.id, c.id)));
}

export interface ActivityFilter {
  group?: ActivityGroup | undefined;
  /** An identity, or 'system' for the bot (the rows without an actor). */
  actor?: IdentityId | 'system' | undefined;
  q?: string | undefined;
  before?: ActivityCursor | undefined;
  limit: number;
}

/** A text for ilike: % and _ are the text, not wildcards. */
const containing = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * The log a page at a time, newest first, with a cursor (at, id) on audit_log_at
 * (Admins) or audit_log_alliance_at (R4/R5). The counts of the groups and the actors follow the scope and the other
 * filters, not the group: each pill says what a click on it shows.
 */
export class ActivityReader {
  private readonly db: Db;
  private readonly deps: PeopleDeps;

  constructor(deps: PeopleDeps) {
    this.db = deps.db;
    this.deps = deps;
  }

  async page(
    scope: ViewScope,
    alliances: readonly BotAlliance[],
    filter: ActivityFilter,
    dir: DirectorySnapshot,
  ): Promise<ActivityPage> {
    const visible = visibleRows(scope, alliances);
    const q = filter.q?.trim() ?? '';
    // The search reads the action, the target and the details, and the names of the server (who did it, about whom).
    const named = q === '' ? [] : dir.search(q, 25).map((m) => m.id);
    // The members without Discord by the main nickname: who did it and about whom.
    const portalNamed =
      q === ''
        ? []
        : (
            await this.db
              .select({ id: playerAccounts.identityId })
              .from(playerAccounts)
              .innerJoin(identities, eq(identities.id, playerAccounts.identityId))
              .where(
                and(
                  eq(playerAccounts.kind, 'main'),
                  isNull(identities.discordUserId),
                  ilike(playerAccounts.nickname, containing(q)),
                ),
              )
              .limit(25)
          ).map((r) => r.id);
    const search =
      q === ''
        ? undefined
        : or(
            ilike(auditLog.action, containing(q)),
            ilike(auditLog.target, containing(q)),
            ilike(sql`${auditLog.details}::text`, containing(q)),
            ...(named.length > 0
              ? [
                  // The actors are identities: the users named are joined on their Discord id.
                  inArray(
                    auditLog.actorId,
                    this.db
                      .select({ id: identities.id })
                      .from(identities)
                      .where(inArray(identities.discordUserId, named)),
                  ),
                  inArray(
                    auditLog.target,
                    named.map((id) => `<@${id}>`),
                  ),
                ]
              : []),
            ...(portalNamed.length > 0
              ? [
                  inArray(auditLog.actorId, portalNamed),
                  // A token may be stored in capitals (audit rows written by hand, old rows): compared in lower case.
                  inArray(
                    sql`lower(${auditLog.target})`,
                    portalNamed.map((id) => `<portal:${id.toLowerCase()}>`),
                  ),
                ]
              : []),
          );
    const byActor =
      filter.actor === undefined
        ? undefined
        : filter.actor === 'system'
          ? isNull(auditLog.actorId)
          : eq(auditLog.actorId, filter.actor);
    const cursor = filter.before === undefined ? undefined : olderThan(filter.before);
    const rows = await this.db
      .select({ ...getTableColumns(auditLog), exactAt })
      .from(auditLog)
      .where(and(visible, byActor, search, filter.group ? groupIs(filter.group) : undefined, cursor))
      .orderBy(desc(auditLog.at), desc(auditLog.id))
      .limit(filter.limit + 1);
    const shown = rows.slice(0, filter.limit);
    const last = shown.at(-1);
    const [byGroup, actorIds] = await Promise.all([
      this.db
        .select({ prefix: prefixOf, n: sql<number>`count(*)::int` })
        .from(auditLog)
        .where(and(visible, byActor, search))
        .groupBy(prefixOf),
      this.db.selectDistinct({ id: auditLog.actorId }).from(auditLog).where(visible),
    ]);
    const counts: Record<ActivityGroup | 'all', number> = {
      all: 0,
      members: 0,
      events: 0,
      giftcodes: 0,
      donations: 0,
      alliances: 0,
      system: 0,
    };
    for (const g of byGroup) {
      counts[groupOf(`${g.prefix}.`)] += g.n;
      counts.all += g.n;
    }
    // Every row shown is visible: the people of the actors name the entries too.
    const people = await readPeople(
      this.deps,
      actorIds.map((a) => a.id),
    );
    const actors: PersonRef[] = actorIds
      .map((a) => personRef(a.id, people, dir))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
    return {
      entries: await this.entries(shown, scope, dir, people),
      next: rows.length > filter.limit && last ? encodeCursor({ at: last.exactAt, id: last.id }) : null,
      counts,
      actors,
    };
  }

  /** `people` with the persons the `<portal:…>` tokens of the rows name (target and details), read once. */
  private async withPortalNames(people: People, rows: readonly AuditRow[]): Promise<People> {
    const missing = portalIds(rows.flatMap(rowTexts)).filter((id) => !people.has(id));
    if (missing.length === 0) return people;
    return new Map([...people, ...(await readPeople(this.deps, missing))]);
  }

  /** The rows about one member (index audit_log_target_at) that the staff member sees, newest first. */
  async ofMember(
    member: Person,
    scope: ViewScope,
    alliances: readonly BotAlliance[],
    dir: DirectorySnapshot,
    limit: number,
  ): Promise<ActivityEntry[]> {
    const target = mention(member);
    const rows = await this.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.target, target), visibleRows(scope, alliances)))
      .orderBy(desc(auditLog.at), desc(auditLog.id))
      .limit(limit);
    const people = await this.withPortalNames(
      await readPeople(
        this.deps,
        rows.map((r) => r.actorId),
      ),
      rows,
    );
    return rows.map((row) => toActivityEntry(row, dir, people, new Map([[target, member.id]])));
  }

  /**
   * The rows with a link to the member they are about, when that member is one the staff member can open; `people`
   * when the caller read the actors already.
   */
  async entries(
    rows: readonly AuditRow[],
    scope: ViewScope,
    dir: DirectorySnapshot,
    people?: People,
  ): Promise<ActivityEntry[]> {
    const named = await this.withPortalNames(
      people ??
        (await readPeople(
          this.deps,
          rows.map((r) => r.actorId),
        )),
      rows,
    );
    const byTarget = await targetIdentities(
      this.db,
      rows.map((r) => r.target),
    );
    const ids = [...new Set(byTarget.values())];
    const known =
      ids.length === 0
        ? []
        : await this.db
            .select({ id: members.identityId })
            .from(members)
            .where(
              and(
                inArray(members.identityId, ids),
                scope.all ? undefined : inArray(members.allianceId, scope.allianceIds),
              ),
            );
    const inScope = new Set(known.map((k) => k.id));
    const memberOf = new Map([...byTarget].filter(([, id]) => inScope.has(id)));
    return rows.map((row) => toActivityEntry(row, dir, named, memberOf));
  }
}
