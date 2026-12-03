/**
 * Members table (desktop, from xl) and member cards (phone, tablet, small laptop).
 * Own table instead of DataTable: it needs rank sections ("R5 — 1"), sort headers of the server and a portalled row
 * menu.
 */
import type { ReactNode } from 'react';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight } from 'lucide-react';
import type { Alliance, MemberRow, MemberSort, SortDir } from '@api/admin';
import {
  AllianceTag,
  AttendanceDots,
  AttendanceRate,
  FurnaceLabel,
  MemberAvatar,
  RankChip,
  StatusPill,
} from '@admin/domain';
import { accountsLabel, dotItems } from '@admin/lib/members';
import { fmtDate, fmtFurnace, fmtRelative } from '@shared/lib/format';
import { Tooltip } from '@shared/ui';
import { AlertMarker, DiplomatMarker, GiftCodesIcon, InGameCell } from './MembersListCells';

export interface MemberGroup {
  key: string;
  title: string | null;
  rows: MemberRow[];
}

export interface SortState {
  key: MemberSort;
  dir: SortDir;
}

export interface MembersListTableProps {
  groups: MemberGroup[];
  sort: SortState;
  onSort: (k: MemberSort) => void;
  onOpen: (r: MemberRow) => void;
  menuFor: (r: MemberRow) => ReactNode;
  allianceOf: (id: string) => Alliance | undefined;
  showAlliance: boolean;
  showStatus: boolean;
}

function SortHead({
  k,
  label,
  sort,
  onSort,
  className,
}: {
  k: MemberSort;
  label: string;
  sort: SortState;
  onSort: (k: MemberSort) => void;
  className?: string;
}) {
  const active = sort.key === k;
  const Icon = !active ? ArrowUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
      className={clsx('px-3 text-left align-middle', className)}
    >
      <button
        type="button"
        onClick={() => onSort(k)}
        className={clsx(
          'group -mx-1.5 inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs font-medium uppercase tracking-wide transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
          active ? 'text-ink' : 'text-ink-muted',
        )}
      >
        {label}
        <Icon
          className={clsx(
            'h-3.5 w-3.5 transition-opacity',
            active ? 'opacity-100' : 'opacity-40 group-hover:opacity-80',
          )}
          aria-hidden
        />
      </button>
    </th>
  );
}
const Head = ({ children, className }: { children: ReactNode; className?: string }) => (
  <th
    scope="col"
    className={clsx(
      'px-3 text-left align-middle text-xs font-medium uppercase tracking-wide text-ink-muted whitespace-nowrap',
      className,
    )}
  >
    {children}
  </th>
);

const isInteractive = (t: EventTarget | null) =>
  t instanceof Element && !!t.closest('button,a,input,select,label,[role="menu"],[tabindex]');

export function MembersListTable({
  groups,
  sort,
  onSort,
  onOpen,
  menuFor,
  allianceOf,
  showAlliance,
  showStatus,
}: MembersListTableProps) {
  const cols = 10;
  return (
    <>
      {/* Desktop */}
      <div className="card hidden overflow-hidden xl:block">
        <table className="w-full table-fixed border-collapse text-sm">
          <thead>
            <tr className="h-11 border-b border-line bg-surface-muted/70">
              <SortHead
                k="member"
                label="Member"
                sort={sort}
                onSort={onSort}
                className="min-w-[240px] pl-5"
              />
              <SortHead k="rank" label="Rank" sort={sort} onSort={onSort} className="w-[64px]" />
              <SortHead k="furnace" label="Furnace" sort={sort} onSort={onSort} className="w-[84px]" />
              <Head className="w-[156px]">In game</Head>
              <Head className="hidden w-[120px] min-[1536px]:table-cell">Accounts</Head>
              <Head className="w-[60px]">Gifts</Head>
              <Head className="w-[120px]">Last 8 events</Head>
              <SortHead k="attendance" label="30 days" sort={sort} onSort={onSort} className="w-[124px]" />
              <SortHead
                k="joined"
                label="Joined"
                sort={sort}
                onSort={onSort}
                className="hidden w-[104px] min-[1360px]:table-cell"
              />
              <th scope="col" className="w-[44px] px-2">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.key}>
              {g.title && (
                <tr className="border-b border-line bg-primary-50/60">
                  <th
                    scope="rowgroup"
                    colSpan={cols}
                    className="px-5 py-2 text-left font-display text-[13px] font-bold tracking-tight text-primary"
                  >
                    {g.title}
                  </th>
                </tr>
              )}
              {g.rows.map((r) => {
                const alliance = allianceOf(r.member.allianceId);
                return (
                  <tr
                    key={r.member.id}
                    onClick={(e) => {
                      if (!isInteractive(e.target)) onOpen(r);
                    }}
                    className="h-[60px] cursor-pointer border-b border-line transition-colors last:border-0 hover:bg-surface-muted/60"
                  >
                    <td className="py-2 pl-5 pr-3 align-middle">
                      <div className="flex min-w-0 items-center gap-3">
                        <MemberAvatar name={r.nickname} size="md" />
                        <div className="min-w-0">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onOpen(r)}
                              title={r.nickname}
                              className="min-w-0 truncate rounded font-semibold text-ink hover:text-primary hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
                            >
                              {r.nickname}
                            </button>
                            {r.member.diplomat && <DiplomatMarker />}
                            <AlertMarker row={r} />
                            {showStatus && r.member.status !== 'approved' && (
                              <StatusPill kind="member" value={r.member.status} />
                            )}
                          </div>
                          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-ink-faint">
                            {showAlliance && <AllianceTag alliance={alliance} />}
                            <span className="shrink-0">{r.main?.fid ?? 'no Player ID'}</span>
                            <span className="min-w-0 truncate">· @{r.member.discordName}</span>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 align-middle">
                      <RankChip rank={r.member.rank} />
                    </td>
                    <td className="px-3 align-middle">
                      <FurnaceLabel level={r.main?.furnaceLevel ?? null} />
                    </td>
                    <td className="px-3 align-middle">
                      <InGameCell main={r.main} ownTag={alliance?.tag} compact />
                    </td>
                    <td className="hidden px-3 align-middle text-[13px] text-ink-muted min-[1536px]:table-cell">
                      {accountsLabel(r)}
                    </td>
                    <td className="px-3 align-middle">
                      <GiftCodesIcon on={r.giftOn} total={r.giftTotal} />
                    </td>
                    <td className="px-3 align-middle">
                      <AttendanceDots items={dotItems(r.last)} />
                    </td>
                    <td className="px-3 align-middle">
                      <AttendanceRate value={r.rate30} size="sm" />
                    </td>
                    <td className="hidden px-3 align-middle text-[13px] text-ink-muted min-[1360px]:table-cell">
                      {r.member.approvedAt ? (
                        <Tooltip label={fmtDate(r.member.approvedAt)}>
                          <span className="whitespace-nowrap">{fmtRelative(r.member.approvedAt)}</span>
                        </Tooltip>
                      ) : (
                        <span className="text-ink-faint">—</span>
                      )}
                    </td>
                    <td className="px-2 text-right align-middle">{menuFor(r)}</td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>

      {/* Phone and tablet: one card per member */}
      <div className="flex flex-col gap-4 xl:hidden">
        {groups.map((g) => (
          <section key={g.key} aria-label={g.title ?? 'Members'}>
            {g.title && (
              <h2 className="mb-2 px-1 font-display text-[13px] font-bold tracking-tight text-primary">
                {g.title}
              </h2>
            )}
            <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 md:grid-cols-2">
              {g.rows.map((r) => {
                const alliance = allianceOf(r.member.allianceId);
                return (
                  <li key={r.member.id}>
                    <button
                      type="button"
                      onClick={() => onOpen(r)}
                      className="card flex w-full items-center gap-3 p-3 text-left transition-colors active:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
                    >
                      {/* The name of the button is the text of the card (label in name), after "Quick view:". */}
                      <span className="sr-only">Quick view: </span>
                      <span aria-hidden>
                        <MemberAvatar name={r.nickname} size="md" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-[15px] font-semibold text-ink">{r.nickname}</span>
                          <RankChip rank={r.member.rank} size="sm" />
                          {r.member.diplomat && <DiplomatMarker />}
                        </span>
                        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px] text-ink-muted">
                          {showAlliance && alliance && (
                            <span className="font-mono text-[11px] font-semibold text-primary">
                              [{alliance.tag}]
                            </span>
                          )}
                          <span className="tabular-nums">{fmtFurnace(r.main?.furnaceLevel ?? null)}</span>
                          <span aria-hidden>·</span>
                          <span className="truncate">
                            {showStatus && r.member.status !== 'approved' ? (
                              <StatusPill kind="member" value={r.member.status} />
                            ) : r.alerts.length > 0 ? (
                              <AlertLine row={r} />
                            ) : (
                              accountsLabel(r)
                            )}
                          </span>
                        </span>
                        <span className="mt-2 flex items-center gap-3">
                          <AttendanceDots items={dotItems(r.last)} />
                          {r.rate30 !== null && (
                            <span className="text-[11px] font-medium tabular-nums text-ink-muted">
                              {Math.round(r.rate30)}%
                            </span>
                          )}
                        </span>
                      </span>
                      <ChevronRight className="h-5 w-5 shrink-0 text-ink-faint" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}

function AlertLine({ row }: { row: MemberRow }) {
  const a = row.alerts[0];
  if (!a) return null;
  const strong = a.kind === 'mismatch' || a.kind === 'left' || a.kind === 'waiting';
  const text =
    a.kind === 'mismatch'
      ? `In game: ${a.detail ?? 'none'}`
      : a.kind === 'waiting'
        ? `Waiting ${a.detail ?? ''}`.trim()
        : a.kind === 'left'
          ? 'Left the server'
          : a.kind === 'manual'
            ? 'Entered by hand'
            : a.kind === 'returning'
              ? 'Former member'
              : a.kind === 'other_state'
                ? `Other state · ${a.detail ?? '?'}`
                : 'Gift codes off';
  return (
    <span className={clsx(strong ? 'font-medium text-amber-700' : 'text-ink-muted')}>
      {text}
      {row.alerts.length > 1 ? ` +${row.alerts.length - 1}` : ''}
    </span>
  );
}

export default MembersListTable;
