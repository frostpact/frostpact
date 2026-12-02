/**
 * One gift code (/gift-codes/:code): where it is (first seen, checked, closed) and the result
 * of each account in scope; R4/R5 see the accounts of their alliance, with the number of the others.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Circle, CircleAlert, CircleCheck, Gift, Loader, Search, Users } from 'lucide-react';
import clsx from 'clsx';
import type { GiftCode, GiftCodeDetail, RedemptionRow, RedemptionStatus } from '@api/admin';
import { useGiftCode } from '@admin/api/queries';
import { AllianceTag, StatusPill } from '@admin/domain';
import {
  GIFTCODE_REDEEM_OFF,
  GIFTCODE_STATUS_LABEL,
  REDEMPTION_STATUS_LABEL,
  giftCodeStatusText,
} from '@admin/domain/labels';
import { PageError } from '@admin/layout/PageState';
import { RouteLink } from '@admin/layout/RouteLink';
import { useScope } from '@admin/lib/scope';
import { to } from '@admin/routes';
import { ApiError } from '@shared/api/client';
import { fmtDateTime, fmtRelative } from '@shared/lib/format';
import { Breadcrumb, DataTable, EmptyState, SearchInput, Skeleton, type Column } from '@shared/ui';
import {
  CopyCodeButton,
  FilterPill,
  PillRow,
  REDEMPTION_ORDER,
  RedemptionBar,
  ScopeNote,
  SegmentDot,
} from './GiftCodeParts';

type Filter = 'all' | RedemptionStatus;
const CRUMB = { label: 'Gift codes', to: '/gift-codes' };

export default function GiftCodePage() {
  const { code = '' } = useParams();
  const query = useGiftCode(code, useScope().me.modules.giftcodeRedeem);
  if (query.isPending) {
    return (
      <div className="space-y-5" aria-busy="true">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (query.isError) {
    const status = query.error instanceof ApiError ? query.error.status : 0;
    if (status === 404 || status === 400) {
      return (
        <div className="space-y-5">
          <Breadcrumb items={[CRUMB, { label: code || 'Unknown code' }]} />
          <div className="card">
            <EmptyState
              icon={Gift}
              title="This gift code is not known"
              text={`The bot has no code called "${code}". Check the spelling or add it from the list.`}
              action={
                <Link to="/gift-codes" className="btn-primary">
                  Back to gift codes
                </Link>
              }
            />
          </div>
        </div>
      );
    }
    return <PageError error={query.error} retry={() => void query.refetch()} />;
  }
  return <GiftCodeDetailView detail={query.data} />;
}

/** The detail of one code; without GIFTCODE_SIGN_KEY nothing is redeemed, so it only says where the code was posted. */
export function GiftCodeDetailView({ detail }: { detail: GiftCodeDetail }) {
  const { admin, alliance, me } = useScope();
  const { code: g, redemptions: rows, queue } = detail;
  const counts = g.counts;
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const base = useMemo(
    () =>
      rows.filter(
        (x) =>
          !needle ||
          [x.nickname, x.fid, x.memberName, x.lastError ?? ''].join(' ').toLowerCase().includes(needle),
      ),
    [rows, needle],
  );
  const shown = useMemo(
    () => (filter === 'all' ? base : base.filter((x) => x.status === filter)),
    [base, filter],
  );
  const countOf = (k: Filter) => (k === 'all' ? base.length : base.filter((x) => x.status === k).length);
  const processed = counts.total - counts.pending;
  const closed = g.status === 'invalid' || g.status === 'expired' || g.status === 'used_up';
  const scopeTag = me.alliance?.tag ?? '?';
  const redeem = me.modules.giftcodeRedeem;

  const columns: Column<RedemptionRow>[] = [
    {
      key: 'account',
      header: 'Account',
      sortValue: (x) => x.nickname.toLowerCase(),
      render: (x) => (
        <div className="min-w-0 py-1">
          <RouteLink
            to={to('/members/:id', { id: x.memberId })}
            className="block truncate rounded font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
          >
            {x.nickname}
          </RouteLink>
          <span className="block truncate text-xs text-ink-muted">{x.memberName}</span>
        </div>
      ),
    },
    {
      key: 'kind',
      header: 'Kind',
      sortValue: (x) => x.accountKind,
      render: (x) => (
        <span
          className={clsx(
            'chip',
            x.accountKind === 'main' ? 'bg-accent-50 text-primary' : 'bg-surface-muted text-ink-muted',
          )}
        >
          {x.accountKind === 'main' ? 'Main' : 'Farm'}
        </span>
      ),
    },
    {
      key: 'fid',
      header: 'Player ID',
      hideBelow: 'md',
      sortValue: (x) => x.fid,
      render: (x) => <span className="font-mono text-[13px]">{x.fid}</span>,
    },
    ...(admin
      ? [
          {
            key: 'alliance',
            header: 'Alliance',
            hideBelow: 'lg' as const,
            sortValue: (x: RedemptionRow) => alliance(x.allianceId)?.tag ?? '',
            render: (x: RedemptionRow) => <AllianceTag alliance={alliance(x.allianceId)} />,
          },
        ]
      : []),
    {
      key: 'status',
      header: 'Result',
      sortValue: (x) => REDEMPTION_STATUS_LABEL[x.status],
      render: (x) => <StatusPill kind="redemption" value={x.status} />,
    },
    {
      key: 'attempts',
      header: 'Attempts',
      align: 'right',
      sortValue: (x) => x.attempts,
      render: (x) => <span className="tabular-nums">{x.attempts}</span>,
    },
    {
      key: 'error',
      header: 'Last error',
      hideBelow: 'md',
      sortValue: (x) => x.lastError ?? '',
      render: (x) =>
        x.lastError ? (
          <span className="text-[13px] text-danger">{x.lastError}</span>
        ) : (
          <span className="text-ink-faint">—</span>
        ),
    },
    {
      key: 'updated',
      header: 'Updated',
      sortValue: (x) => x.updatedAt,
      render: (x) => (
        <span className="whitespace-nowrap">
          {fmtDateTime(x.updatedAt)}
          <span className="block text-[11px] text-ink-faint">{fmtRelative(x.updatedAt)}</span>
        </span>
      ),
    },
  ];

  const emptyText =
    g.status === 'validating'
      ? 'The canary account is checking this code. Accounts follow once it is confirmed.'
      : g.status === 'invalid'
        ? 'The code is not valid, so nothing was redeemed.'
        : admin
          ? 'Nobody has gift codes on.'
          : `No account of [${scopeTag}] has a result for this code.`;

  return (
    <div className="space-y-5">
      <Breadcrumb items={[CRUMB, { label: g.code }]} />
      {!redeem && (
        <p role="status" className="card border-l-4 border-l-accent p-4 text-sm text-ink">
          {GIFTCODE_REDEEM_OFF}
        </p>
      )}

      <section className="card space-y-5 p-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="break-all font-mono text-[26px] font-bold leading-tight tracking-tight text-primary">
            {g.code}
          </h1>
          {redeem ? (
            <StatusPill kind="giftcode" value={g.status} />
          ) : (
            <span className="chip bg-surface-muted text-ink-muted">
              {giftCodeStatusText(g.status, false)}
            </span>
          )}
          <CopyCodeButton code={g.code} withText />
        </div>
        <p className="-mt-3 text-sm text-ink-muted">
          {g.source === 'auto'
            ? 'Found by the bot on whiteoutsurvival.dev.'
            : `Added by ${g.addedBy?.name ?? 'staff'}.`}
        </p>
        <Timeline g={g} redeem={redeem} />
      </section>

      {!admin && <ScopeNote tag={scopeTag} hidden={g.hidden} />}

      {!redeem ? (
        <p className="card p-5 text-sm text-ink-muted">Posted in #gift-codes.</p>
      ) : (
        <>
          <section aria-label="Results" className="card space-y-4 p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-display text-base font-semibold text-ink">Results by account</h2>
              <span className="text-[13px] text-ink-muted">
                {counts.total === 0 ? 'No accounts yet' : `${processed} of ${counts.total} accounts done`}
              </span>
            </div>
            <RedemptionBar counts={counts} thick />
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Tile
                label="Accounts"
                value={counts.total}
                icon={<Users className="h-3.5 w-3.5 text-ink-muted" aria-hidden />}
              />
              {REDEMPTION_ORDER.map((s) => (
                <Tile
                  key={s}
                  label={REDEMPTION_STATUS_LABEL[s]}
                  value={counts[s]}
                  icon={<SegmentDot status={s} />}
                />
              ))}
            </div>
            {counts.failed > 0 && <FailedWhy rows={rows} />}
            {g.status === 'active' && queue.paused && counts.pending > 0 && (
              <Notice>
                The queue is paused: {counts.pending}{' '}
                {counts.pending === 1 ? 'account waits' : 'accounts wait'} until an Admin resumes it.{' '}
                <Link to="/gift-codes" className="font-medium text-primary underline">
                  See the queue
                </Link>
              </Notice>
            )}
            {closed && counts.pending > 0 && (
              <Notice>
                This code is {GIFTCODE_STATUS_LABEL[g.status].toLowerCase()}: the bot stopped and left{' '}
                {counts.pending} {counts.pending === 1 ? 'account' : 'accounts'} as pending.
              </Notice>
            )}
          </section>

          <section aria-label="Redemptions" className="space-y-3">
            <PillRow label="Filter by result">
              <FilterPill active={filter === 'all'} count={countOf('all')} onClick={() => setFilter('all')}>
                All
              </FilterPill>
              {REDEMPTION_ORDER.map((s) => (
                <FilterPill key={s} active={filter === s} count={countOf(s)} onClick={() => setFilter(s)}>
                  {REDEMPTION_STATUS_LABEL[s]}
                </FilterPill>
              ))}
            </PillRow>
            <div className="flex flex-wrap items-center gap-3">
              <SearchInput value={q} onChange={setQ} placeholder="Search account or owner" />
              {(q || filter !== 'all') && (
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => {
                    setQ('');
                    setFilter('all');
                  }}
                >
                  Clear filters
                </button>
              )}
            </div>
            <DataTable
              rows={shown}
              columns={columns}
              rowKey={(x) => x.fid}
              pageSize={20}
              initialSort={{ key: 'updated', dir: 'desc' }}
              empty={
                rows.length === 0 ? (
                  <EmptyState icon={Users} title="No accounts yet" text={emptyText} />
                ) : (
                  <EmptyState
                    icon={Search}
                    title="No account matches"
                    text="Try another result or clear the search."
                  />
                )
              }
            />
          </section>
        </>
      )}
    </div>
  );
}

function Tile({ label, value, icon }: { label: string; value: number; icon: ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-surface-muted/50 px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-xs text-ink-muted">
        {icon}
        <span className="truncate">{label}</span>
      </div>
      <div className="mt-1 font-display text-2xl font-bold leading-none tabular-nums text-ink">{value}</div>
    </div>
  );
}

function FailedWhy({ rows }: { rows: RedemptionRow[] }) {
  const why = new Map<string, number>();
  for (const x of rows) {
    if (x.status !== 'failed') continue;
    const k = x.lastError || 'Unknown error';
    why.set(k, (why.get(k) ?? 0) + 1);
  }
  const list = [...why.entries()].sort((a, b) => b[1] - a[1]);
  return (
    <p className="text-[13px] text-ink-muted">
      <span className="font-medium text-ink">Why accounts failed:</span>{' '}
      {list.map(([k, n], i) => (
        <span key={k}>
          {i > 0 && ' · '}
          {k} <span className="font-medium tabular-nums text-ink">{n}</span>
        </span>
      ))}
    </p>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-xl bg-amber-400/20 px-3 py-2 text-[13px] text-ink">
      <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

type StepState = 'done' | 'current' | 'failed' | 'upcoming';
interface Step {
  label: string;
  state: StepState;
  at: string | null;
  note: string;
}

/** First seen, checked on the canary, closed: the bot keeps no time of the closing, only the state. */
function Timeline({ g, redeem }: { g: GiftCode; redeem: boolean }) {
  const closedNote: Record<string, string> = {
    completed: 'Done: nothing left to redeem',
    expired: GIFTCODE_STATUS_LABEL.expired,
    used_up: GIFTCODE_STATUS_LABEL.used_up,
    invalid: GIFTCODE_STATUS_LABEL.invalid,
  };
  const steps: Step[] = [
    {
      label: 'First seen',
      state: 'done',
      at: g.firstSeenAt,
      note: g.source === 'auto' ? 'Found by the bot' : 'Added by staff',
    },
    g.validatedAt
      ? { label: 'Validated', state: 'done', at: g.validatedAt, note: 'The canary account redeemed it' }
      : g.status === 'validating'
        ? { label: 'Validated', state: 'current', at: null, note: 'Checking it on the canary account' }
        : g.status === 'invalid'
          ? {
              label: 'Validated',
              state: 'failed',
              at: null,
              note: 'Not valid: the canary account refused it',
            }
          : { label: 'Validated', state: 'upcoming', at: null, note: '—' },
    g.status === 'active'
      ? { label: 'Closed', state: 'current', at: null, note: 'Still being redeemed' }
      : g.status === 'validating'
        ? { label: 'Closed', state: 'upcoming', at: null, note: '—' }
        : {
            label: 'Closed',
            state: g.status === 'completed' ? 'done' : 'failed',
            at: null,
            note: closedNote[g.status] ?? '—',
          },
  ];
  // Nothing is checked on the canary account without the key: only the first step is true.
  const shownSteps = redeem ? steps : steps.slice(0, 1);
  const LINE: Record<StepState, string> = {
    done: 'border-accent',
    current: 'border-accent-300 border-dashed',
    failed: 'border-danger',
    upcoming: 'border-line',
  };
  return (
    <ol className="grid gap-4 sm:grid-cols-3 sm:gap-5">
      {shownSteps.map((s) => {
        const Icon =
          s.state === 'done'
            ? CircleCheck
            : s.state === 'current'
              ? Loader
              : s.state === 'failed'
                ? CircleAlert
                : Circle;
        return (
          <li
            key={s.label}
            className={clsx('border-l-2 pl-4 sm:border-l-0 sm:border-t-2 sm:pl-0 sm:pt-3', LINE[s.state])}
          >
            <div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-ink-muted">
              <Icon
                className={clsx(
                  'h-3.5 w-3.5',
                  s.state === 'done' && 'text-accent-600',
                  s.state === 'current' && 'animate-spin text-accent-600',
                  s.state === 'failed' && 'text-danger',
                )}
                aria-hidden
              />
              {s.label}
            </div>
            <div className="mt-1 text-sm font-semibold text-ink">
              {s.at
                ? fmtDateTime(s.at)
                : s.state === 'upcoming'
                  ? '—'
                  : s.state === 'current'
                    ? 'Not yet'
                    : 'Yes'}
            </div>
            <div className="text-xs text-ink-muted">{s.at ? `${fmtRelative(s.at)} · ${s.note}` : s.note}</div>
          </li>
        );
      })}
    </ol>
  );
}
