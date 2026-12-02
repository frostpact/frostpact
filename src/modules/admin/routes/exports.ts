import { zValidator } from '@hono/zod-validator';
import type { Context, Hono } from 'hono';
import { asIdentityId, type Person } from '../../../core/identity/types.ts';
import type { Rank } from '../../../core/permissions.ts';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { toCsv } from '../../events/csv.ts';
import type { Alliance as BotAlliance } from '../../structure/allianceRepo.ts';
import { attendanceExportQuery, membersQuery } from '../api/schemas.ts';
import type { AttendanceCell, AttendanceMatrix, MembersPage } from '../api/types.ts';
import type { AdminEnv } from '../auth/session.ts';
import { MembersReader } from '../read/members.ts';
import { viewScope, type ViewScope } from '../scope.ts';
import { adminStrings } from '../strings.ts';
import { readMatrix } from './attendance.ts';
import type { AdminServices } from './services.ts';

const MEMBER_COLUMNS = [
  'member_id',
  'discord_user_id',
  'discord_name',
  'nickname',
  'alliance',
  'rank',
  'status',
  'player_id',
  'furnace',
  'state',
  'in_game_alliance',
  'in_game_rank',
  'farm_accounts',
  'gift_codes_on',
  'gift_codes_total',
  'attendance_30d_pct',
  'diplomat',
  'approved_at_utc',
];

/** The words of a cell of the matrix in the export; `na` (another alliance) is empty. */
export const CELL_LABEL: Record<AttendanceCell, string> = {
  present: 'Present',
  absent: 'Absent',
  going: 'Going',
  maybe: 'Maybe',
  notgoing: 'Not going',
  noanswer: 'No answer',
  notmember: 'Not a member yet',
  cancelled: 'Cancelled',
  na: '',
};

const pad = (n: number) => String(n).padStart(2, '0');
/** "2026-11-24 15:00", UTC. */
export function utcMinute(iso: string): string {
  const d = new Date(iso);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
const pct = (rate: number | null) => (rate === null ? '' : String(Math.round(rate)));

/**
 * The tag of the one alliance of the export, or `all` (the file name); null alliance for the log row then. An Admin without `?alliance=` exports every alliance, also on a server that has only one.
 */
function exportScope(scope: ViewScope, alliances: readonly BotAlliance[]) {
  const one =
    !scope.all && scope.allianceIds.length === 1
      ? alliances.find((a) => a.id === scope.allianceIds[0])
      : undefined;
  return { slug: one ? one.tag.toLowerCase() : 'all', allianceId: one?.id ?? null, tag: one?.tag ?? 'all' };
}

export function membersCsv(page: MembersPage, alliances: readonly BotAlliance[]): string {
  const tag = (id: string) => alliances.find((a) => String(a.id) === id)?.tag ?? '';
  return toCsv([
    MEMBER_COLUMNS,
    ...page.rows.map((r) => [
      r.member.id,
      r.member.discordUserId ?? '',
      r.member.discordName,
      r.nickname,
      tag(r.member.allianceId),
      r.member.rank,
      r.member.status,
      r.main?.fid ?? '',
      r.main?.furnaceLevel === null || r.main === null ? '' : String(r.main.furnaceLevel),
      r.main?.state === null || r.main === null ? '' : String(r.main.state),
      r.main?.ingameAllianceTag ?? '',
      r.main?.ingameRank ?? '',
      String(r.farms.length),
      String(r.giftOn),
      String(r.giftTotal),
      pct(r.rate30),
      r.member.diplomat ? 'yes' : 'no',
      r.member.approvedAt === null ? '' : utcMinute(r.member.approvedAt),
    ]),
  ]);
}

const rankIn = (filter: 'all' | 'staff' | Rank, rank: Rank) =>
  filter === 'all' ? true : filter === 'staff' ? rank === 'R4' || rank === 'R5' : rank === filter;

/** `people`: the person of each member id, for the snowflake (empty for a person without Discord). */
export function attendanceCsv(
  matrix: AttendanceMatrix,
  rank: 'all' | 'staff' | Rank,
  alliances: readonly BotAlliance[],
  people: ReadonlyMap<string, Person>,
): string {
  const tag = (id: string) => alliances.find((a) => String(a.id) === id)?.tag ?? '';
  return toCsv([
    [
      'member_id',
      'discord_user_id',
      'nickname',
      'alliance',
      'rank',
      'attendance_pct',
      ...matrix.columns.map((c) => `${c.eventName} ${utcMinute(c.occurrence.startsAt)} UTC`),
    ],
    ...matrix.rows
      .filter((r) => rankIn(rank, r.rank))
      .map((r) => [
        r.memberId,
        people.get(r.memberId)?.discordUserId ?? '',
        r.nickname,
        tag(r.allianceId),
        r.rank,
        pct(r.rate),
        ...r.cells.map((x) => CELL_LABEL[x]),
      ]),
  ]);
}

/**
 * The members list and the attendance matrix as CSV, in the scope of the lists,
 * with cells a spreadsheet never reads as a formula (toCsv); each download leaves a log row without #bot-log.
 */
export function mountExportsRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  const members = new MembersReader({ db: deps.db, identities: deps.identities, modules: deps.modules });
  const download = async (
    c: Context<AdminEnv>,
    name: string,
    scope: ViewScope,
    alliances: readonly BotAlliance[],
    csv: string,
    rows: number,
  ) => {
    const { slug, allianceId, tag } = exportScope(scope, alliances);
    const day = deps.now().toISOString().slice(0, 10);
    await deps.audit.record(
      {
        actorId: c.var.staff.actor.identityId,
        action: `export.${name}`,
        target: `${name}.csv`,
        details: { rows, alliance: tag },
        allianceId,
      },
      { notify: false },
    );
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${name}-${slug}-${day}.csv"`);
    // The UTF-8 BOM first, as the attendance file of the Attendance button on Discord: without it Excel reads the file
    // in the local code page and garbles Cyrillic and Chinese names.
    return c.body(`\uFEFF${csv}`);
  };

  app.get('/api/admin/exports/members.csv', zValidator('query', membersQuery, invalidHook), async (c) => {
    const { actor } = c.var.staff;
    const query = c.req.valid('query');
    const alliances = await deps.alliances.list();
    const scope = viewScope(
      actor,
      alliances,
      query.alliance === undefined ? undefined : Number(query.alliance),
    );
    const page = await members.list(actor, scope, alliances, query, await s.directory.snapshot(), deps.now());
    return download(c, 'members', scope, alliances, membersCsv(page, alliances), page.rows.length);
  });

  app.get(
    '/api/admin/exports/attendance.csv',
    zValidator('query', attendanceExportQuery, invalidHook),
    async (c) => {
      if (!deps.modules.events || deps.events === null) {
        throw new ApiError(404, 'not_found', adminStrings.moduleOff);
      }
      const query = c.req.valid('query');
      const { matrix, scope } = await readMatrix(s, c.var.staff.actor, query);
      const alliances = await deps.alliances.list();
      // member_id is the identity; the snowflake goes next to it, as in the members file.
      const people = await deps.identities.people(matrix.rows.map((r) => asIdentityId(r.memberId)));
      const csv = attendanceCsv(matrix, query.rank, alliances, people);
      const rows = matrix.rows.filter((r) => rankIn(query.rank, r.rank)).length;
      return download(c, 'attendance', scope, alliances, csv, rows);
    },
  );
}
