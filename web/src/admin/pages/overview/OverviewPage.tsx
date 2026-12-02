import { useState } from 'react';
import { motion } from 'framer-motion';
import clsx from 'clsx';
import { CalendarCheck, Gift, Inbox, Users } from 'lucide-react';
import type { Overview } from '@api/admin';
import { useOverview } from '@admin/api/queries';
import { PageError } from '@admin/layout/PageState';
import { RouteLink } from '@admin/layout/RouteLink';
import { ATTENTION_LINK } from '@admin/lib/members';
import { useScope } from '@admin/lib/scope';
import { isReleased, to } from '@admin/routes';
import { fmtPct, fmtTime, fmtWeekday } from '@shared/lib/format';
import { KpiCard, PageHeader, Skeleton } from '@shared/ui';
import {
  OverviewActivity,
  OverviewAttendance,
  OverviewLatestGiftCode,
  OverviewNeedsAttention,
  OverviewNextEvents,
} from './OverviewPanels';

const D = 24 * 3_600_000;
const greeting = (now: Date) => {
  const h = now.getUTCHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
};
const sameUtcDay = (a: Date, b: Date) =>
  a.getUTCFullYear() === b.getUTCFullYear() &&
  a.getUTCMonth() === b.getUTCMonth() &&
  a.getUTCDate() === b.getUTCDate();
/** "tonight at 19:30 UTC", "tomorrow at 14:00 UTC", "on Thu 26 Nov at 14:00 UTC" */
function whenPhrase(iso: string, now: Date) {
  const d = new Date(iso);
  if (sameUtcDay(d, now)) return `${d.getUTCHours() >= 18 ? 'tonight' : 'today'} at ${fmtTime(d)}`;
  if (sameUtcDay(d, new Date(now.getTime() + D))) return `tomorrow at ${fmtTime(d)}`;
  return `on ${fmtWeekday(d)} at ${fmtTime(d)}`;
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const fade = {
  hidden: { opacity: 0, y: 10 },
  show: (i: number) => ({
    opacity: 1,
    y: 0,
    transition: { delay: i * 0.035, duration: 0.26, ease: 'easeOut' as const },
  }),
};
/** A KPI links to its page once that page is released. */
const kpiTo = (path: string) => (isReleased(path) ? path : undefined);
/** On a phone the KPI tiles sit in two columns: stack icon above the value so labels do not truncate. */
const kpiCls = 'h-full max-sm:flex-col max-sm:items-start max-sm:gap-3 max-sm:p-4';
const linkCls = 'font-semibold text-ink underline-offset-4 hover:underline';

/** Staff home on the bot's data: summary, what needs a look, what comes next. */
export default function OverviewPage() {
  const { me, admin, alliances, alliance } = useScope();
  const [filter, setFilter] = useState<string | null>(null);
  const activeFilter = admin && filter !== null && alliances.some((a) => a.id === filter) ? filter : null;
  const overview = useOverview(activeFilter);
  const now = new Date();
  const showAlliance = admin && activeFilter === null;
  const firstName = me.discordName.split(/\s+/)[0] ?? me.discordName;
  const totalApproved = alliances.reduce((n, a) => n + (a.approvedMembers ?? 0), 0);

  return (
    <div>
      <PageHeader
        className="mb-3"
        title={`${greeting(now)}, ${firstName}`}
        subtitle={`${fmtWeekday(now)} · all times in UTC`}
      />

      {admin && alliances.length > 1 && (
        <div className="mb-5 flex flex-wrap gap-2" role="group" aria-label="Filter by alliance">
          {[
            { id: null, label: 'All alliances', count: totalApproved },
            ...alliances.map((a) => ({ id: a.id, label: a.tag, count: a.approvedMembers ?? 0 })),
          ].map((p) => {
            const on = activeFilter === p.id;
            return (
              <button
                key={p.id ?? 'all'}
                type="button"
                aria-pressed={on}
                onClick={() => setFilter(p.id)}
                className={clsx(
                  'inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
                  on
                    ? 'border-primary bg-primary text-white'
                    : 'border-line bg-surface text-ink-muted hover:bg-surface-muted hover:text-ink',
                )}
              >
                {p.label}
                <span
                  className={clsx(
                    'inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums',
                    on ? 'bg-accent text-primary' : 'bg-surface-muted text-ink-muted',
                  )}
                >
                  {p.count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {overview.isPending ? (
        <OverviewSkeleton />
      ) : overview.isError ? (
        <PageError error={overview.error} retry={() => void overview.refetch()} />
      ) : (
        <OverviewBody data={overview.data} now={now} showAlliance={showAlliance} alliance={alliance} />
      )}
    </div>
  );
}

function OverviewBody({
  data,
  now,
  showAlliance,
  alliance,
}: {
  data: Overview;
  now: Date;
  showAlliance: boolean;
  alliance: ReturnType<typeof useScope>['alliance'];
}) {
  const { kpis } = data;
  const nextUp = data.nextEvents[0];
  const memberTrend =
    kpis.newThisWeek > 0
      ? Math.round((kpis.newThisWeek / Math.max(1, kpis.approved - kpis.newThisWeek)) * 100)
      : null;
  return (
    <>
      <motion.p
        custom={0}
        variants={fade}
        initial="hidden"
        animate="show"
        className="mb-5 text-sm leading-relaxed text-ink-muted"
      >
        {kpis.pending > 0 ? (
          <RouteLink to="/requests" className={linkCls}>
            {plural(kpis.pending, 'request', 'requests')} waiting
          </RouteLink>
        ) : (
          <span>No requests waiting</span>
        )}
        <span aria-hidden> · </span>
        {data.attention.length > 0 ? (
          <RouteLink to={ATTENTION_LINK} className={linkCls}>
            {plural(data.attention.length, 'member needs', 'members need')} attention
          </RouteLink>
        ) : (
          <span>Nothing needs attention</span>
        )}
        <span aria-hidden> · </span>
        {nextUp ? (
          nextUp.linked && nextUp.occurrence.id !== null ? (
            <RouteLink
              to={to('/events/:id/occurrences/:occurrenceId', {
                id: nextUp.event.id,
                occurrenceId: nextUp.occurrence.id,
              })}
              className={linkCls}
            >
              {nextUp.event.name} {whenPhrase(nextUp.occurrence.startsAt, now)}
            </RouteLink>
          ) : (
            <span className="font-semibold text-ink">
              {nextUp.event.name} {whenPhrase(nextUp.occurrence.startsAt, now)}
            </span>
          )
        ) : (
          <span>No upcoming events</span>
        )}
      </motion.p>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {[
          {
            key: 'members',
            node: (
              <KpiCard
                icon={Users}
                value={kpis.approved}
                label="Members"
                to={kpiTo('/members')}
                tone="neutral"
                className={kpiCls}
                trend={memberTrend === null ? undefined : { value: memberTrend, label: 'this week' }}
              />
            ),
          },
          {
            key: 'pending',
            node: (
              <KpiCard
                icon={Inbox}
                value={kpis.pending}
                label="Pending requests"
                to={kpiTo('/requests')}
                tone={kpis.pending > 0 ? 'accent' : 'neutral'}
                className={clsx(kpiCls, kpis.pending > 0 && 'ring-1 ring-accent-300')}
              />
            ),
          },
          {
            key: 'attendance',
            node: (
              <KpiCard
                icon={CalendarCheck}
                value={kpis.avgRate30 === null ? '—' : fmtPct(kpis.avgRate30)}
                label="Attendance 30 days"
                to={kpiTo('/attendance')}
                tone="neutral"
                className={kpiCls}
              />
            ),
          },
          {
            key: 'gift',
            node: (
              <KpiCard
                icon={Gift}
                value={kpis.redeemedThisMonth ?? '—'}
                label="Gift codes redeemed"
                to={kpiTo('/gift-codes')}
                tone="neutral"
                className={kpiCls}
              />
            ),
          },
        ].map((k, i) => (
          <motion.div
            key={k.key}
            custom={i + 1}
            variants={fade}
            initial="hidden"
            animate="show"
            className="min-w-0"
          >
            {k.node}
          </motion.div>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-ink-faint">
        Members: approved{kpis.newThisWeek > 0 ? `, ${kpis.newThisWeek} new in the last 7 days` : ''}. Gift
        codes: successful redemptions this month.
      </p>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <motion.div custom={5} variants={fade} initial="hidden" animate="show" className="min-w-0">
          <OverviewNeedsAttention
            showAlliance={showAlliance}
            stalled={data.stalledEvents}
            items={data.attention.map((a) => ({
              member: a.member,
              nickname: a.nickname,
              alerts: a.alerts,
              alliance: alliance(a.allianceId),
            }))}
          />
        </motion.div>
        <motion.div custom={6} variants={fade} initial="hidden" animate="show" className="min-w-0">
          <OverviewNextEvents
            showAlliance={showAlliance}
            items={data.nextEvents.map((item) => ({ item, alliance: alliance(item.event.allianceId) }))}
          />
        </motion.div>
        <motion.div custom={7} variants={fade} initial="hidden" animate="show" className="min-w-0">
          <OverviewAttendance top={data.leaders.top} low={data.leaders.low} />
        </motion.div>
        <motion.div custom={8} variants={fade} initial="hidden" animate="show" className="min-w-0">
          <OverviewLatestGiftCode latest={data.latestGiftCode} />
        </motion.div>
        {data.activity !== null && (
          <motion.div
            custom={9}
            variants={fade}
            initial="hidden"
            animate="show"
            className="min-w-0 lg:col-span-2"
          >
            <OverviewActivity entries={data.activity} />
          </motion.div>
        )}
      </div>
    </>
  );
}

function OverviewSkeleton() {
  return (
    <div role="status" aria-label="Loading">
      <Skeleton className="mb-5 h-4 w-2/3" />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-28 rounded-2xl" />
        ))}
      </div>
      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-64 rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
