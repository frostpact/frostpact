/**
 * Donations (/donations, Admins only): the Ko-fi payments of this month or the last one, the
 * goal of the month as the announcements count it, the tests on request. The name and the message are shown only when
 * the donor made them public: the bot keeps nothing else.
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, Coffee, HandCoins, Heart, Info, Settings, Users } from 'lucide-react';
import type { Donation } from '@api/admin';
import { useDonations } from '@admin/api/queries';
import { GoalProgress, StatusPill } from '@admin/domain';
import { PageError } from '@admin/layout/PageState';
import { fmtDateTime } from '@shared/lib/format';
import {
  DataTable,
  EmptyState,
  KpiCard,
  PageHeader,
  Select,
  Skeleton,
  Switch,
  Tabs,
  type Column,
} from '@shared/ui';
import { coffeeWord, money, monthLabel, postedState } from './DonationParts';

const TYPES: Donation['type'][] = ['Donation', 'Subscription', 'Shop Order', 'Commission'];
const excerpt = (s: string | null) => (!s ? '' : s.length > 60 ? `${s.slice(0, 57)}...` : s);

export default function DonationsPage() {
  const [which, setWhich] = useState<'this' | 'last'>('this');
  const [type, setType] = useState('all');
  const [vis, setVis] = useState('all');
  const [tests, setTests] = useState(false);
  // The current month by the server's clock; the last one by the key it gives back.
  const current = useDonations(null, tests);
  const lastKey = current.data?.previous.month ?? null;
  const last = useDonations(which === 'last' ? lastKey : null, tests);
  const page = which === 'last' ? last.data : current.data;

  const monthRows = useMemo(() => page?.rows ?? [], [page]);
  const rows = useMemo(
    () =>
      monthRows.filter(
        (d) => (type === 'all' || d.type === type) && (vis === 'all' || (vis === 'public') === d.isPublic),
      ),
    [monthRows, type, vis],
  );

  if (current.isPending) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (current.isError) return <PageError error={current.error} retry={() => void current.refetch()} />;
  const { month: thisMonth, previous: lastMonth } = current.data;
  const sel = which === 'this' ? thisMonth : lastMonth;
  const goal = sel.goal;
  const typeTabs = [
    { key: 'all', label: 'All', count: monthRows.length },
    ...TYPES.map((t) => ({ key: t, label: t, count: monthRows.filter((d) => d.type === t).length })),
  ];

  const columns: Column<Donation>[] = [
    {
      key: 'date',
      header: 'Date',
      sortValue: (d) => d.kofiAt,
      render: (d) => <span className="whitespace-nowrap text-[13px]">{fmtDateTime(d.kofiAt)}</span>,
    },
    {
      key: 'from',
      header: 'From',
      sortValue: (d) => d.fromName ?? 'zzz',
      render: (d) =>
        d.isPublic && d.fromName ? (
          <span className="font-medium text-ink">{d.fromName}</span>
        ) : (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-ink">An anonymous chief</span>
            <span className="chip h-5 bg-surface-muted text-ink-muted">Private</span>
          </span>
        ),
    },
    {
      key: 'type',
      header: 'Type',
      sortValue: (d) => d.type,
      render: (d) => (
        <span className="text-[13px]">
          {d.type}
          {d.tierName ? <span className="text-ink-muted"> · {d.tierName}</span> : null}
        </span>
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      sortValue: (d) => d.amount,
      render: (d) => <span className="font-medium tabular-nums">{money(d.amount, d.currency)}</span>,
    },
    {
      key: 'coffees',
      header: 'Coffees',
      align: 'right',
      hideBelow: 'md',
      sortValue: (d) => d.coffees ?? -1,
      render: (d) =>
        d.coffees === null ? (
          <span className="text-ink-faint">-</span>
        ) : (
          <span className="tabular-nums">{d.coffees}</span>
        ),
    },
    {
      key: 'announced',
      header: 'In #supporters',
      sortValue: (d) => (d.announcedAt ? 0 : 1),
      render: (d) => <StatusPill kind="donation" value={postedState(d)} />,
    },
    {
      key: 'message',
      header: 'Message',
      hideBelow: 'lg',
      render: (d) => <span className="text-[13px] text-ink-muted">{excerpt(d.message) || '-'}</span>,
    },
  ];

  return (
    <div>
      <PageHeader
        title="Donations"
        count={rows.length}
        subtitle="Ko-fi payments received by the bot."
        actions={
          <Link to="/donations/settings" className="btn-outline">
            <Settings className="h-4 w-4" />
            Donation settings
          </Link>
        }
      />

      <div className="mb-4 max-w-full overflow-x-auto">
        <Tabs
          items={[
            { key: 'this', label: 'This month' },
            { key: 'last', label: 'Last month' },
          ]}
          value={which}
          onChange={(k) => {
            setWhich(k === 'last' ? 'last' : 'this');
            setType('all');
          }}
        />
      </div>

      <div className="card mb-4 p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="font-display text-base font-semibold text-ink">
            Monthly goal · {monthLabel(sel.month)}
          </h2>
          <Link to="/donations/settings" className="text-xs font-medium text-accent-700 hover:underline">
            Edit goal
          </Link>
        </div>
        {goal ? (
          <GoalProgress
            percent={sel.percent ?? 0}
            label={`${money(sel.total, goal.currency)} of ${money(goal.amount, goal.currency)} · ${coffeeWord(sel.coffees)}`}
            caption="Donations and subscription payments in the goal currency. Tests, shop orders and commissions do not count."
          />
        ) : (
          <p className="text-sm text-ink-muted">
            No monthly goal set.{' '}
            <Link to="/donations/settings" className="font-medium text-accent-700 hover:underline">
              Set one in Donation settings.
            </Link>
          </p>
        )}
      </div>

      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          icon={HandCoins}
          tone="primary"
          value={thisMonth.goal ? money(thisMonth.total, thisMonth.goal.currency) : '-'}
          label="This month"
        />
        <KpiCard
          icon={Users}
          value={sel.supporters}
          label={`Supporters · ${which === 'this' ? 'this month' : 'last month'}`}
        />
        <KpiCard
          icon={Coffee}
          value={sel.coffees}
          label={`Coffees · ${which === 'this' ? 'this month' : 'last month'}`}
        />
        <KpiCard
          icon={CalendarClock}
          tone="neutral"
          value={lastMonth.goal ? money(lastMonth.total, lastMonth.goal.currency) : '-'}
          label="Last month"
        />
      </div>

      <div className="mb-3 flex items-start gap-2 rounded-xl bg-accent-50 px-3 py-2 text-[13px] text-ink">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent-700" />
        <span>Exact amounts are visible only here and in #bot-log.</span>
      </div>

      <div className="mb-3 flex min-w-0 flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 max-w-full overflow-x-auto">
          <Tabs items={typeTabs} value={type} onChange={setType} />
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-4">
          <Select
            aria-label="Visibility"
            className="w-44"
            value={vis}
            onChange={(e) => setVis(e.target.value)}
            options={[
              { value: 'all', label: 'Public and private' },
              { value: 'public', label: 'Public' },
              { value: 'private', label: 'Private' },
            ]}
          />
          <Switch checked={tests} onChange={setTests} label="Show tests" />
        </div>
      </div>

      {which === 'last' && last.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <DataTable<Donation>
          rows={rows}
          columns={columns}
          rowKey={(d) => d.id}
          pageSize={15}
          initialSort={{ key: 'date', dir: 'desc' }}
          empty={
            <EmptyState
              icon={Heart}
              title="No payments match"
              text="Try another type or turn on Show tests."
            />
          }
        />
      )}
    </div>
  );
}
