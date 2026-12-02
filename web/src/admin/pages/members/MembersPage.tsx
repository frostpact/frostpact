/**
 * Members (/members): the members of the alliances in scope with in-game data, gift codes and
 * the "last 8 events" dots. Filters, pills and order are applied by the server. The filters live in
 * the URL so other pages can link here already filtered:
 *   ?filter=all|R5|R4|R3|R2|R1|attention|giftoff|farms|manual|returning  ?status=approved|pending|left|rejected|any
 *   ?alliance=<alliance id> (Admin)  ?q=<text>  ?group=1  ?member=<member id> (opens the quick view)
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import clsx from 'clsx';
import {
  ArrowRightLeft,
  CalendarCheck,
  Download,
  Ellipsis,
  Gift,
  Handshake,
  Inbox,
  Plus,
  Repeat2,
  ShieldAlert,
  TriangleAlert,
  UserMinus,
  UserRound,
  Users,
} from 'lucide-react';
import type { MemberRow, MemberSort, Rank } from '@api/admin';
import type { Verdict } from '@api/core';
import {
  actionFailed,
  actionFeedback,
  useChangeRank,
  useRemoveMember,
  useSetDiplomat,
  useTransferMember,
} from '@admin/api/mutations';
import { membersExportPath, useMember, useMembers } from '@admin/api/queries';
import { RankChip } from '@admin/domain';
import { PageError } from '@admin/layout/PageState';
import {
  ATTENTION_LINK,
  parsePill,
  parseStatus,
  PILLS,
  plural,
  RANKS,
  rankChoices,
  STATUS_OPTIONS,
} from '@admin/lib/members';
import { useScope } from '@admin/lib/scope';
import { isOpen, to } from '@admin/routes';
import { ApiError } from '@shared/api/client';
import { fmtDateShort, fmtPct, fmtTime } from '@shared/lib/format';
import { useDebounced } from '@shared/lib/useDebounced';
import {
  ConfirmDialog,
  EmptyState,
  KpiCard,
  PageHeader,
  SearchInput,
  Select,
  Skeleton,
  Switch,
} from '@shared/ui';
import { MembersListDrawer } from './MembersListDrawer';
import { MembersListMenu, type MenuEntry } from './MembersListMenu';
import { MembersListMove } from './MembersListMove';
import { MembersListTable, type MemberGroup, type SortState } from './MembersListTable';

const DEFAULT_SORT: SortState = { key: 'rank', dir: 'desc' };

export default function MembersPage() {
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const { me, admin, alliances: visibleAlliances, alliance } = useScope();
  /** A KPI links to its page when this staff member can open it (released, its part of the bot on). */
  const kpiTo = (path: string) => (isOpen(path, me) ? path : undefined);

  // ---------- URL state ----------
  const pill = parsePill(sp.get('filter'));
  const status = parseStatus(sp.get('status'));
  const q = sp.get('q') ?? '';
  const group = sp.get('group') === '1';
  const memberParam = sp.get('member');
  const allianceParam = sp.get('alliance') ?? '';
  const allianceFilter = admin && visibleAlliances.some((a) => a.id === allianceParam) ? allianceParam : '';
  const setParams = (patch: Record<string, string | null>) =>
    setSp(
      (prev) => {
        const n = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(patch)) {
          if (v === null || v === '') n.delete(k);
          else n.set(k, v);
        }
        return n;
      },
      { replace: true },
    );

  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  const onSort = (k: MemberSort) =>
    setSort((s) =>
      s.key === k
        ? { key: k, dir: s.dir === 'asc' ? 'desc' : 'asc' }
        : { key: k, dir: k === 'member' ? 'asc' : 'desc' },
    );

  // ---------- rows (filtered, counted and sorted by the server) ----------
  const search = useDebounced(q.trim(), 200);
  const listQuery = {
    alliance: allianceFilter || undefined,
    status,
    q: search || undefined,
    filter: pill,
    sort: sort.key,
    dir: sort.dir,
  };
  const list = useMembers(listQuery);
  const rows = list.data?.rows ?? [];
  const groups: MemberGroup[] = useMemo(
    () =>
      group
        ? [...RANKS]
            .reverse()
            .map((rank) => {
              const inRank = rows.filter((r) => r.member.rank === rank);
              return { key: rank, title: `${rank} — ${inRank.length}`, rows: inRank };
            })
            .filter((g) => g.rows.length > 0)
        : [{ key: 'all', title: null, rows }],
    [group, rows],
  );

  // ---------- actions (the verdicts of each row come from the server) ----------
  const changeRank = useChangeRank();
  const transfer = useTransferMember();
  const remove = useRemoveMember();
  const diplomat = useSetDiplomat();
  const [moveRow, setMoveRow] = useState<MemberRow | null>(null);
  const [removeRow, setRemoveRow] = useState<MemberRow | null>(null);
  const destinationsFor = (r: MemberRow) =>
    r.actions.transferTo.map((id) => alliance(id)).filter((a) => a !== undefined);

  const doRank = (r: MemberRow, rank: Rank) =>
    changeRank.mutate(
      { id: r.member.id, rank },
      {
        onSuccess: (res) =>
          actionFeedback('Rank changed', `${r.nickname} is now ${rank}. Discord roles are updated.`, res),
        onError: actionFailed,
      },
    );
  const doMove = (toAllianceId: string) => {
    const r = moveRow;
    if (!r) return;
    const dest = alliance(toAllianceId);
    transfer.mutate(
      { id: r.member.id, allianceId: toAllianceId },
      {
        onSuccess: (res) => {
          actionFeedback(
            'Member moved',
            `${r.nickname} moved to ${dest?.tag ?? 'the new alliance'} (rank reset to R1). The staff of ${dest?.tag ?? 'the destination'} is notified.`,
            res,
          );
          setMoveRow(null);
          if (!admin && memberParam === r.member.id) setParams({ member: null });
        },
        onError: actionFailed,
      },
    );
  };
  const doDiplomat = (r: MemberRow) => {
    const on = !r.member.diplomat;
    diplomat.mutate(
      { id: r.member.id, on },
      {
        onSuccess: (res) =>
          actionFeedback(
            on ? 'Diplomat role given' : 'Diplomat role taken',
            on ? `${r.nickname} is now a Diplomat.` : `${r.nickname} is no longer a Diplomat.`,
            res,
          ),
        onError: actionFailed,
      },
    );
  };
  const doRemove = () => {
    const r = removeRow;
    if (!r) return;
    remove.mutate(
      { id: r.member.id },
      {
        onSuccess: (res) =>
          actionFeedback(
            'Member removed',
            `${r.nickname} was removed from the alliance. Gift codes stopped and roles were removed.`,
            res,
          ),
        onError: actionFailed,
      },
    );
  };

  const rankEntries = (r: MemberRow): MenuEntry[] =>
    rankChoices(r).map(({ rank, verdict }) => ({
      key: rank,
      label: rank === r.member.rank ? 'Current rank' : `Change to ${rank}`,
      lead: <RankChip rank={rank} size="sm" />,
      current: rank === r.member.rank,
      verdict,
      onSelect: () => doRank(r, rank),
    }));
  const manageEntries = (r: MemberRow): MenuEntry[] => [
    ...(r.member.status === 'pending'
      ? [{ key: 'review', label: 'Review the request', icon: Inbox, onSelect: () => navigate('/requests') }]
      : []),
    {
      key: 'move',
      label: 'Move to another alliance',
      icon: ArrowRightLeft,
      verdict: r.actions.transfer,
      onSelect: () => setMoveRow(r),
    },
    {
      key: 'diplomat',
      label: r.member.diplomat ? 'Take the Diplomat role' : 'Give the Diplomat role',
      icon: Handshake,
      verdict: r.actions.diplomat,
      onSelect: () => doDiplomat(r),
    },
    {
      key: 'remove',
      label: 'Remove from the alliance',
      icon: UserMinus,
      danger: true,
      dividerBefore: true,
      verdict: r.actions.remove,
      onSelect: () => setRemoveRow(r),
    },
  ];
  const rowEntries = (r: MemberRow): MenuEntry[] => {
    const [first, ...rest] = manageEntries(r);
    const view: MenuEntry = {
      key: 'view',
      label: 'View profile',
      icon: UserRound,
      onSelect: () => navigate(to('/members/:id', { id: r.member.id })),
    };
    const rank: MenuEntry = {
      key: 'rank',
      label: 'Change rank',
      icon: Repeat2,
      verdict: r.actions.rank,
      children: rankEntries(r),
    };
    if (!first) return [view, rank];
    return first.key === 'review' ? [view, first, rank, ...rest] : [view, rank, first, ...rest];
  };
  const menuFor = (r: MemberRow) => (
    <MembersListMenu
      label={`Actions for ${r.nickname}`}
      heading={r.nickname}
      entries={rowEntries(r)}
      triggerClassName="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
      trigger={<Ellipsis className="h-4 w-4" aria-hidden />}
    />
  );

  // ---------- quick view (the member's page, for the gift codes and a member out of the list) ----------
  const detail = useMember(memberParam);
  const detailError = detail.error instanceof ApiError ? detail.error : null;
  const outOfScope = detailError?.status === 403;
  const unknownMember = detailError?.status === 404;
  useEffect(() => {
    if (unknownMember) setParams({ member: null });
  }, [unknownMember]);
  const drawerRow = memberParam
    ? (detail.data?.row ?? rows.find((r) => r.member.id === memberParam) ?? null)
    : null;
  const noRank: Verdict = { ok: true };

  // ---------- header numbers ----------
  const page = list.data;
  const summary = page?.summary;
  const scopeAlliance = allianceFilter
    ? alliance(allianceFilter)
    : !admin
      ? (me.alliance ?? undefined)
      : undefined;
  const subtitle = [
    scopeAlliance
      ? `[${scopeAlliance.tag}] ${scopeAlliance.name} · State ${scopeAlliance.state}`
      : 'All alliances',
    summary?.lastSyncAt
      ? `Last sync ${fmtDateShort(summary.lastSyncAt)}, ${fmtTime(summary.lastSyncAt)}`
      : 'Not synced yet',
  ].join(' · ');

  const filtersActive = pill !== 'all' || status !== 'approved' || !!q || !!allianceFilter;
  const clearFilters = () => setParams({ filter: null, status: null, q: null, alliance: null });
  const noMembersAtAll = !!page && page.counts.all === 0 && !filtersActive;

  return (
    <div className="space-y-5 pb-16 lg:pb-0">
      <PageHeader
        title="Members"
        count={summary?.approved}
        subtitle={subtitle}
        actions={
          <>
            {/* The view as CSV: the same filters and order; the server writes the file and the log row. */}
            <a href={membersExportPath(listQuery)} download className="btn-outline">
              <Download className="h-4 w-4" aria-hidden />
              Export
            </a>
            <Link to="/members/add" className="btn-primary hidden lg:inline-flex">
              <Plus className="h-4 w-4" aria-hidden />
              Add member
            </Link>
          </>
        }
      />

      {outOfScope && (
        <div className="card">
          <EmptyState
            icon={ShieldAlert}
            title="This belongs to another alliance."
            text="You can only open members of the alliances you manage."
            action={
              <button type="button" className="btn-outline" onClick={() => setParams({ member: null })}>
                Back to members
              </button>
            }
          />
        </div>
      )}

      {list.isError && !page ? (
        <div className="card">
          <PageError error={list.error} retry={() => void list.refetch()} />
        </div>
      ) : (
        <>
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22 }}
            className="hidden grid-cols-2 gap-4 sm:grid xl:grid-cols-4"
          >
            <KpiCard
              icon={Users}
              tone="primary"
              value={summary?.approved ?? '—'}
              label={allianceFilter || !admin ? 'Members' : 'Members, all alliances'}
              to="/members"
            />
            <KpiCard
              icon={TriangleAlert}
              value={summary?.attention ?? '—'}
              label="Need attention"
              to={ATTENTION_LINK}
            />
            <KpiCard
              icon={Gift}
              tone="neutral"
              value={summary?.giftOff ?? '—'}
              label="With gift codes off"
              to="/members?filter=giftoff"
            />
            <KpiCard
              icon={CalendarCheck}
              value={summary && summary.avgRate30 !== null ? fmtPct(summary.avgRate30) : '—'}
              label="Average attendance, 30 days"
              to={kpiTo('/attendance')}
            />
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25, delay: 0.06 }}
            className="space-y-3"
          >
            <div
              role="tablist"
              aria-label="Filter members"
              className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6 lg:mx-0 lg:flex-wrap lg:overflow-visible lg:px-0 lg:pb-0"
            >
              {PILLS.map((p) => {
                const active = p.key === pill;
                const n = page?.counts[p.key] ?? 0;
                const warn = p.key === 'attention' && n > 0;
                return (
                  <button
                    key={p.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setParams({ filter: p.key === 'all' ? null : p.key })}
                    className={clsx(
                      'inline-flex h-9 shrink-0 items-center gap-2 rounded-full border px-3.5 text-[13px] font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
                      active
                        ? 'border-primary bg-primary text-white shadow-card'
                        : 'border-line bg-surface text-ink-muted hover:border-line-strong hover:text-ink',
                    )}
                  >
                    {p.label}
                    <span
                      className={clsx(
                        'inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums',
                        active
                          ? 'bg-accent text-primary'
                          : warn
                            ? 'bg-warning text-amber-800'
                            : 'bg-surface-muted text-ink-muted',
                      )}
                    >
                      {n}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <SearchInput
                value={q}
                onChange={(v) => setParams({ q: v })}
                placeholder="Search nickname, Discord name or Player ID"
                className="sm:!w-80"
              />
              <Select
                aria-label="Status"
                className="!w-[calc(50%-5px)] sm:!w-48"
                value={status}
                onChange={(e) => setParams({ status: e.target.value === 'approved' ? null : e.target.value })}
                options={STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              />
              {admin && (
                <Select
                  aria-label="Alliance"
                  className="!w-[calc(50%-5px)] sm:!w-48"
                  value={allianceFilter}
                  onChange={(e) => setParams({ alliance: e.target.value })}
                  options={[
                    { value: '', label: 'All alliances' },
                    ...visibleAlliances.map((a) => ({ value: a.id, label: `[${a.tag}] ${a.name}` })),
                  ]}
                />
              )}
              <Switch
                checked={group}
                onChange={(v) => setParams({ group: v ? '1' : null })}
                label="Group by rank"
                className="py-1 sm:ml-auto"
              />
            </div>

            {filtersActive && page && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                <span>
                  Showing {rows.length} of {plural(page.counts.all, 'person', 'people')}
                </span>
                <button
                  type="button"
                  onClick={clearFilters}
                  className="font-medium text-ink-muted underline-offset-2 hover:text-ink hover:underline"
                >
                  Clear filters
                </button>
              </div>
            )}

            {list.isPending ? (
              <div className="card space-y-3 p-5" aria-busy="true">
                {[0, 1, 2, 3, 4].map((i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : rows.length === 0 ? (
              <div className="card">
                {noMembersAtAll ? (
                  <EmptyState
                    icon={Users}
                    title="No members yet. Add the first one."
                    action={
                      <Link to="/members/add" className="btn-primary">
                        <Plus className="h-4 w-4" aria-hidden />
                        Add member
                      </Link>
                    }
                  />
                ) : (
                  <EmptyState
                    icon={Users}
                    title="No members match these filters."
                    text="Try another search, another status or clear the filters."
                    action={
                      <button type="button" className="btn-outline" onClick={clearFilters}>
                        Clear filters
                      </button>
                    }
                  />
                )}
              </div>
            ) : (
              <MembersListTable
                groups={groups}
                sort={sort}
                onSort={onSort}
                onOpen={(r) => setParams({ member: r.member.id })}
                menuFor={menuFor}
                allianceOf={alliance}
                showAlliance={admin && !allianceFilter}
                showStatus={status !== 'approved'}
              />
            )}
          </motion.div>
        </>
      )}

      <Link
        to="/members/add"
        aria-label="Add member"
        className="btn-primary fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 z-30 h-12 rounded-full px-5 shadow-pop lg:hidden"
      >
        <Plus className="h-5 w-5" aria-hidden />
        Add member
      </Link>

      <MembersListDrawer
        row={outOfScope ? null : drawerRow}
        alliance={drawerRow ? alliance(drawerRow.member.allianceId) : undefined}
        giftCodes={detail.data?.giftCodes}
        onClose={() => setParams({ member: null })}
        rankEntries={drawerRow ? rankEntries(drawerRow) : []}
        rankVerdict={drawerRow ? drawerRow.actions.rank : noRank}
        moreEntries={drawerRow ? manageEntries(drawerRow) : []}
      />

      <MembersListMove
        row={moveRow}
        from={moveRow ? alliance(moveRow.member.allianceId) : undefined}
        destinations={moveRow ? destinationsFor(moveRow) : []}
        busy={transfer.isPending}
        onClose={() => setMoveRow(null)}
        onConfirm={doMove}
      />

      <ConfirmDialog
        open={!!removeRow}
        onClose={() => setRemoveRow(null)}
        onConfirm={doRemove}
        danger
        confirmLabel="Remove"
        title={removeRow ? `Remove ${removeRow.nickname}?` : 'Remove member?'}
        text={
          removeRow
            ? `Remove ${removeRow.nickname} from ${alliance(removeRow.member.allianceId)?.tag ?? 'the alliance'}? Gift codes stop and roles are removed.`
            : ''
        }
      />
    </div>
  );
}
