/**
 * Member page (/members/:id): header with the Manage member actions, alerts, then the tabs.
 * Gift codes only with the giftcodes module, Activity only for the Admins (older log rows have no alliance).
 */
import type { ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import clsx from 'clsx';
import { ArrowRight, Ban, CircleCheck, Clock, Lock, LogOut, UserX, Users } from 'lucide-react';
import { useMember } from '@admin/api/queries';
import { AlertChip, WarningList } from '@admin/domain';
import { PageError } from '@admin/layout/PageState';
import { useScope } from '@admin/lib/scope';
import { ApiError } from '@shared/api/client';
import { fmtDateShort, fmtDateTime, fmtRelative } from '@shared/lib/format';
import { Breadcrumb, Button, EmptyState, Skeleton, Tabs } from '@shared/ui';
import MemberDetailAccounts from './MemberDetailAccounts';
import MemberDetailActivity from './MemberDetailActivity';
import MemberDetailAttendance from './MemberDetailAttendance';
import MemberDetailGiftCodes from './MemberDetailGiftCodes';
import MemberDetailHeader from './MemberDetailHeader';
import MemberDetailOverview from './MemberDetailOverview';
import { accountsOf, DAY_MS, MEMBER_TABS, type MemberTab } from './MemberDetailShared';

const CRUMB_ROOT = { label: 'Members', to: '/members' };

function Banner({
  tone,
  icon: Icon,
  title,
  children,
  action,
}: {
  tone: 'warning' | 'danger' | 'neutral';
  icon: typeof Clock;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const cls = {
    warning: 'border-amber-200 bg-warning text-amber-800',
    danger: 'border-danger/20 bg-danger/10 text-danger',
    neutral: 'border-line bg-surface-muted text-ink',
  }[tone];
  return (
    <div
      role="status"
      className={clsx('flex flex-col gap-3 rounded-2xl border px-4 py-3 sm:flex-row sm:items-center', cls)}
    >
      <Icon className="hidden h-5 w-5 shrink-0 sm:block" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <Icon className="h-4 w-4 shrink-0 sm:hidden" aria-hidden />
          {title}
        </p>
        {children && <div className="mt-0.5 text-[13px] opacity-90">{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export default function MemberPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { me, alliance } = useScope();
  const query = useMember(id);

  const tabParam = params.get('tab') as MemberTab | null;
  const tab: MemberTab = tabParam && MEMBER_TABS.includes(tabParam) ? tabParam : 'overview';
  const goTab = (t: string) => {
    if (MEMBER_TABS.includes(t as MemberTab))
      setParams(t === 'overview' ? {} : { tab: t }, { replace: true });
  };
  const back = (
    <Button variant="primary" icon={Users} onClick={() => navigate('/members')}>
      Back to Members
    </Button>
  );

  if (query.isPending) {
    return (
      <div className="space-y-5" aria-busy="true">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-56 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (query.isError) {
    const status = query.error instanceof ApiError ? query.error.status : 0;
    if (status === 404 || status === 400) {
      return (
        <div>
          <Breadcrumb items={[CRUMB_ROOT, { label: 'Not found' }]} className="mb-4" />
          <div className="card">
            <EmptyState
              icon={UserX}
              title="Member not found"
              text={`No member with ID “${id}”. The link may be old, or the request was withdrawn with /unregister.`}
              action={back}
            />
          </div>
        </div>
      );
    }
    if (status === 403) {
      return (
        <div>
          <Breadcrumb items={[CRUMB_ROOT, { label: 'Another alliance' }]} className="mb-4" />
          <div className="card">
            <EmptyState
              icon={Lock}
              title="This belongs to another alliance."
              text="R4 and R5 see only the members of their own alliance."
              action={back}
            />
          </div>
        </div>
      );
    }
    return (
      <div className="card">
        <PageError error={query.error} retry={() => void query.refetch()} />
      </div>
    );
  }

  const detail = query.data;
  const { row, leftAt, flags } = detail;
  const member = row.member;
  const accounts = accountsOf(detail);
  const memberAlliance = alliance(member.allianceId);
  const codeCount = new Set((detail.giftCodes ?? []).map((r) => r.code)).size;
  const items = [
    { key: 'overview', label: 'Overview' },
    { key: 'accounts', label: 'Accounts', count: accounts.length },
    // The attendance is the events module's: no tab while it is off.
    ...(me.modules.events
      ? [{ key: 'attendance', label: 'Attendance', count: detail.attendance.dots.length }]
      : []),
    ...(detail.giftCodes !== null ? [{ key: 'gift-codes', label: 'Gift codes', count: codeCount }] : []),
    ...(detail.activity !== null
      ? [{ key: 'activity', label: 'Activity', count: detail.activity.length }]
      : []),
  ];
  const shown = items.some((i) => i.key === tab) ? tab : 'overview';
  const retryAt = member.rejectedAt ? new Date(new Date(member.rejectedAt).getTime() + DAY_MS) : null;

  return (
    <div className="space-y-5">
      <Breadcrumb items={[CRUMB_ROOT, { label: row.nickname }]} />

      <MemberDetailHeader detail={detail} alliance={memberAlliance} accounts={accounts} onTab={goTab} />

      {member.status === 'pending' && (
        <Banner
          tone="warning"
          icon={Clock}
          title="Waiting for review"
          action={
            <Link to="/requests" className="btn-primary btn-sm">
              Open Requests
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          }
        >
          Requested {fmtRelative(member.requestedAt)} ({fmtDateTime(member.requestedAt)}).{' '}
          {member.hasReviewCard
            ? 'Approve or reject it from Requests, or from its card in the staff channel.'
            : 'There is no review card for this request: register the player with Add member.'}
          {flags.length > 0 && (
            <div className="mt-2">
              <WarningList warnings={flags} />
            </div>
          )}
        </Banner>
      )}
      {member.status === 'rejected' && (
        <Banner tone="danger" icon={Ban} title="Rejected">
          {member.rejectedReason ? `Reason: ${member.rejectedReason}. ` : ''}
          {retryAt &&
            (retryAt.getTime() > Date.now()
              ? `They can register again from ${fmtDateTime(retryAt)}.`
              : 'They can register again now.')}{' '}
          Read-only.
        </Banner>
      )}
      {member.status === 'left' && (
        <Banner tone="neutral" icon={LogOut} title="Not a member">
          {leftAt ? `Left on ${fmtDateTime(leftAt)}. ` : ''}Gift codes are off and the roles were removed. The
          data below is read-only history.
        </Banner>
      )}

      <section aria-label="Alerts" className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">Alerts</span>
        {row.alerts.length > 0 ? (
          row.alerts.map((a) => (
            <AlertChip
              key={a.kind}
              kind={a.kind}
              detail={a.kind === 'left' && leftAt ? fmtDateShort(leftAt) : a.detail}
            />
          ))
        ) : (
          <span className="chip bg-success/10 text-ink">
            <CircleCheck size={12} strokeWidth={2.4} className="text-success" aria-hidden />
            No warnings.
          </span>
        )}
      </section>

      <Tabs variant="underline" items={items} value={shown} onChange={goTab} />
      {/* entry animation only: an exit animation would swallow the first click after switching tab */}
      <motion.div
        key={shown}
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.16 }}
      >
        {shown === 'overview' && (
          <MemberDetailOverview detail={detail} alliance={memberAlliance} accounts={accounts} onTab={goTab} />
        )}
        {shown === 'accounts' && <MemberDetailAccounts member={member} accounts={accounts} />}
        {shown === 'attendance' && <MemberDetailAttendance detail={detail} />}
        {shown === 'gift-codes' && detail.giftCodes !== null && (
          <MemberDetailGiftCodes
            approved={member.status === 'approved'}
            results={detail.giftCodes}
            accounts={accounts}
          />
        )}
        {shown === 'activity' && detail.activity !== null && (
          <MemberDetailActivity entries={detail.activity} />
        )}
      </motion.div>
    </div>
  );
}
