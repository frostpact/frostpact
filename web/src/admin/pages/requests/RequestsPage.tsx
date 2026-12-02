/**
 * Requests (/requests): the players waiting for a staff review, oldest first, with Approve and
 * Reject as on the review card, and the last decisions. A request without a card is listed apart.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Clock, Inbox, TriangleAlert, UserPlus, X } from 'lucide-react';
import clsx from 'clsx';
import type { RequestRow } from '@api/admin';
import { useRequests } from '@admin/api/queries';
import { AlertChip, AllianceTag, MemberAvatar, PermissionHint, WarningList } from '@admin/domain';
import { PageError } from '@admin/layout/PageState';
import { useScope } from '@admin/lib/scope';
import { to } from '@admin/routes';
import { fmtDateTime, fmtRelative } from '@shared/lib/format';
import { Button, Card, EmptyState, KpiCard, PageHeader, Skeleton, Tabs } from '@shared/ui';
import { ApproveModal, RejectModal } from './RequestsModals';
import { AccountLine, OVERDUE_HOURS } from './RequestsShared';

type Filter = 'all' | 'overdue' | 'warnings';

function RequestCard({
  row,
  showAlliance,
  onApprove,
  onReject,
}: {
  row: RequestRow;
  showAlliance: boolean;
  onApprove: () => void;
  onReject: () => void;
}) {
  const { alliance } = useScope();
  const { member, account, flags, waitingHours, review } = row;
  return (
    <article className="card p-4 sm:p-5" aria-label={`Request from ${member.discordName}`}>
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-3">
          <MemberAvatar name={member.discordName} size="lg" />
          <div className="min-w-0">
            <Link
              to={to('/members/:id', { id: member.id })}
              className="block truncate font-display text-[16px] font-semibold text-ink hover:underline"
            >
              @{member.discordName}
            </Link>
            <p className="mt-0.5 text-[13px] text-ink-muted" title={fmtDateTime(member.requestedAt)}>
              Requested {fmtRelative(member.requestedAt)}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {showAlliance && <AllianceTag alliance={alliance(member.allianceId)} />}
          {waitingHours >= OVERDUE_HOURS && <AlertChip kind="waiting" detail={`${waitingHours} h`} />}
          {member.previouslyApproved && <AlertChip kind="returning" />}
        </div>
      </header>

      <div className="mt-4 space-y-3">
        {account ? (
          <AccountLine acc={account} />
        ) : (
          <p className="text-[13px] text-ink-muted">No account data on this request.</p>
        )}
        <WarningList warnings={flags} />
      </div>

      <footer className="mt-4 grid grid-cols-2 items-center gap-2 border-t border-line pt-4 sm:flex sm:flex-wrap [&_.btn-primary]:w-full [&_.btn-outline]:w-full sm:[&_.btn-primary]:w-auto sm:[&_.btn-outline]:w-auto">
        <PermissionHint verdict={review}>
          <Button icon={Check} onClick={onApprove}>
            Approve
          </Button>
        </PermissionHint>
        <PermissionHint verdict={review}>
          <Button variant="outline" icon={X} onClick={onReject}>
            Reject
          </Button>
        </PermissionHint>
        <Link
          to={to('/members/:id', { id: member.id })}
          className="btn-ghost col-span-2 justify-center sm:ml-auto sm:justify-start"
        >
          View member
        </Link>
      </footer>
    </article>
  );
}

export default function RequestsPage() {
  const { admin, alliance } = useScope();
  const query = useRequests(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [mode, setMode] = useState<'approve' | 'reject' | null>(null);
  const [target, setTarget] = useState<RequestRow | null>(null);

  if (query.isPending) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (query.isError) return <PageError error={query.error} retry={() => void query.refetch()} />;

  const { requests, decisions } = query.data;
  const rows = requests.filter((r) => r.member.hasReviewCard);
  const noCard = requests.filter((r) => !r.member.hasReviewCard);
  const overdue = rows.filter((r) => r.waitingHours >= OVERDUE_HOURS);
  const withWarnings = rows.filter((r) => r.flags.length > 0);
  const shown = filter === 'overdue' ? overdue : filter === 'warnings' ? withWarnings : rows;
  // The dialog keeps the row it opened with, read again after each change.
  const current = target ? (requests.find((r) => r.member.id === target.member.id) ?? target) : null;
  const open = (m: 'approve' | 'reject', row: RequestRow) => {
    setTarget(row);
    setMode(m);
  };
  const close = () => setMode(null);

  return (
    <div>
      <PageHeader
        title="Requests"
        count={rows.length}
        subtitle="Players waiting for a staff review, oldest first."
        actions={
          <Link to="/members/add" className="btn-outline">
            <UserPlus className="h-4 w-4" />
            Add member
          </Link>
        }
      />

      <div className="mb-4 grid grid-cols-3 gap-2 sm:hidden" aria-label="Summary">
        {(
          [
            [rows.length, 'Waiting'],
            [overdue.length, `${OVERDUE_HOURS} h or more`],
            [withWarnings.length, 'Warnings'],
          ] as const
        ).map(([v, l]) => (
          <div key={l} className="card px-3 py-2.5">
            <p className="font-display text-xl font-semibold leading-none text-ink">{v}</p>
            <p className="mt-1 text-xs text-ink-muted">{l}</p>
          </div>
        ))}
      </div>
      <div className="mb-6 hidden gap-4 sm:grid sm:grid-cols-3">
        <KpiCard icon={Inbox} value={rows.length} label="Waiting for review" />
        <KpiCard
          icon={Clock}
          value={overdue.length}
          label={`Waiting ${OVERDUE_HOURS} h or more`}
          tone={overdue.length > 0 ? 'primary' : 'accent'}
        />
        <KpiCard icon={TriangleAlert} value={withWarnings.length} label="With warnings" tone="neutral" />
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section aria-label="Pending requests" className="min-w-0 space-y-4">
          {rows.length > 0 && (
            <Tabs
              items={[
                { key: 'all', label: 'All', count: rows.length },
                { key: 'overdue', label: `${OVERDUE_HOURS} h or more`, count: overdue.length },
                { key: 'warnings', label: 'With warnings', count: withWarnings.length },
              ]}
              value={filter}
              onChange={(k) => setFilter(k as Filter)}
            />
          )}

          {rows.length === 0 ? (
            <div className="card">
              <EmptyState
                icon={Inbox}
                title="No pending requests."
                text="New requests from players show up here, with their account and warnings."
                action={
                  <Link to="/members/add" className="btn-primary">
                    <UserPlus className="h-4 w-4" />
                    Add member
                  </Link>
                }
              />
            </div>
          ) : shown.length === 0 ? (
            <div className="card">
              <EmptyState
                icon={Inbox}
                title="No requests match this filter."
                action={
                  <Button variant="outline" onClick={() => setFilter('all')}>
                    Show all requests
                  </Button>
                }
              />
            </div>
          ) : (
            shown.map((r) => (
              <RequestCard
                key={r.member.id}
                row={r}
                showAlliance={admin}
                onApprove={() => open('approve', r)}
                onReject={() => open('reject', r)}
              />
            ))
          )}

          {noCard.length > 0 && (
            <p className="rounded-xl border border-dashed border-line-strong px-4 py-3 text-[13px] text-ink-muted">
              {noCard.length === 1 ? '1 more request has' : `${noCard.length} more requests have`} no review
              card in Discord, so it cannot be reviewed here:{' '}
              {noCard.map((r, i) => (
                <span key={r.member.id}>
                  {i > 0 && ', '}
                  <Link
                    to={to('/members/:id', { id: r.member.id })}
                    className="font-medium text-ink underline-offset-2 hover:underline"
                  >
                    @{r.member.discordName}
                  </Link>
                </span>
              ))}
              .
            </p>
          )}
        </section>

        <Card
          title="Recently reviewed"
          subtitle="Last 10 approvals and rejections"
          className="xl:sticky xl:top-4"
        >
          {decisions.length === 0 ? (
            <p className="text-[13px] text-ink-muted">Nothing reviewed yet.</p>
          ) : (
            <ul className="-my-1 divide-y divide-line">
              {decisions.map((e) => {
                const ok = e.action === 'member.approved';
                return (
                  <li key={e.id} className="flex items-start gap-3 py-3">
                    <span
                      className={clsx(
                        'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
                        ok ? 'bg-success/10 text-[#1c7a4c]' : 'bg-danger/10 text-danger',
                      )}
                    >
                      {ok ? <Check className="h-4 w-4" aria-hidden /> : <X className="h-4 w-4" aria-hidden />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-ink">
                        {e.targetMemberId ? (
                          <Link
                            to={to('/members/:id', { id: e.targetMemberId })}
                            className="font-medium hover:underline"
                          >
                            {e.targetText}
                          </Link>
                        ) : (
                          <span className="font-medium">{e.targetText}</span>
                        )}{' '}
                        {ok ? <>approved as {String(e.details.rank ?? '')}</> : 'rejected'}
                      </p>
                      {!ok && e.details.reason ? (
                        <p className="mt-0.5 line-clamp-2 text-[13px] text-ink-muted">
                          {String(e.details.reason)}
                        </p>
                      ) : null}
                      <p className="mt-0.5 text-xs text-ink-faint" title={fmtDateTime(e.at)}>
                        by {e.actor.name} · {fmtRelative(e.at)}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>

      {current && (
        <ApproveModal
          key={`a-${current.member.id}`}
          open={mode === 'approve'}
          onClose={close}
          row={current}
          alliance={alliance(current.member.allianceId)}
        />
      )}
      {current && (
        <RejectModal
          key={`r-${current.member.id}`}
          open={mode === 'reject'}
          onClose={close}
          row={current}
          alliance={alliance(current.member.allianceId)}
        />
      )}
    </div>
  );
}
