/** Overview tab of the member page: main account, membership, attendance summary, recent gift codes. */
import { ArrowRight, Gift, UserX } from 'lucide-react';
import type { Alliance, MemberDetail, PlayerAccount } from '@api/admin';
import {
  AllianceTag,
  AttendanceDots,
  AttendanceRate,
  FurnaceLabel,
  RankChip,
  StatusPill,
} from '@admin/domain';
import { useScope } from '@admin/lib/scope';
import { RouteLink } from '@admin/layout/RouteLink';
import { dotItems } from '@admin/lib/members';
import { to } from '@admin/routes';
import { fmtDate, fmtDateTime, fmtRelative } from '@shared/lib/format';
import { Badge, Button, Card, EmptyState } from '@shared/ui';
import { MemberPortalCard } from './MemberPortalCard';
import { CopyValue, DAY_MS, Field, GiftcodesChip, dataSourceText, inGameText } from './MemberDetailShared';

export interface MemberDetailOverviewProps {
  detail: MemberDetail;
  alliance: Alliance | undefined;
  accounts: PlayerAccount[];
  onTab: (tab: string) => void;
}

export default function MemberDetailOverview({
  detail,
  alliance,
  accounts,
  onTab,
}: MemberDetailOverviewProps) {
  const { me } = useScope();
  const { row, leftAt, attendance, giftCodes } = detail;
  const member = row.member;
  const main = row.main;
  const counted = member.approvedAt !== null;
  const since30 = new Date(Date.now() - 30 * DAY_MS).toISOString();
  const endedIn30 = attendance.dots.filter((d) => d.startsAt >= since30).length;
  const recent = (giftCodes ?? []).slice(0, 5);
  const mismatch = main?.allianceMismatchDays ?? 0;

  return (
    <div className="grid gap-5 lg:grid-cols-3 lg:items-start">
      {/* Main account */}
      <Card
        className="lg:col-span-2"
        title="Main account"
        subtitle={
          row.farms.length ? `Farm accounts (${row.farms.length}) in the Accounts tab` : 'Farm accounts: None'
        }
        actions={
          <Button variant="ghost" size="sm" onClick={() => onTab('accounts')}>
            All accounts
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        }
      >
        {!main ? (
          <EmptyState
            icon={UserX}
            title="No accounts"
            text={
              member.status === 'rejected'
                ? 'The bot deletes the accounts of a rejected request.'
                : 'This member has no main account on record.'
            }
            className="py-6"
          />
        ) : (
          <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
            <Field label="Nickname">
              <span className="break-words font-medium">{main.nickname}</span>
            </Field>
            <Field label="Player ID">
              <CopyValue label="Player ID" value={main.fid} />
            </Field>
            <Field label="Furnace">
              <FurnaceLabel level={main.furnaceLevel} showRaw />
            </Field>
            <Field label="State">
              {main.state ?? <span className="text-ink-faint">?</span>}
              {main.state !== null && alliance && main.state !== alliance.state && (
                <span className="ml-2 text-xs text-amber-800">Alliance is in state {alliance.state}</span>
              )}
            </Field>
            <Field
              label="In game"
              hint={
                mismatch > 0 ? (
                  <span className="flex items-center gap-2">
                    <span>
                      Different alliance in game for {mismatch} day{mismatch === 1 ? '' : 's'}
                    </span>
                    <span className="h-1.5 w-12 overflow-hidden rounded-full bg-surface-muted" aria-hidden>
                      <span
                        className={`block h-full rounded-full ${mismatch >= 2 ? 'bg-amber-400' : 'bg-accent-400'}`}
                        style={{ width: `${Math.min(100, (mismatch / 2) * 100)}%` }}
                      />
                    </span>
                    {mismatch >= 2 && <span className="text-amber-800">alert</span>}
                  </span>
                ) : undefined
              }
            >
              {inGameText(main)}
            </Field>
            <Field label="Gift codes" hint="Only the player can turn gift codes on or off.">
              <GiftcodesChip on={main.giftcodesEnabled} />
            </Field>
            <Field label="Last synced">
              {main.lastSyncedAt ? (
                <span title={fmtDateTime(main.lastSyncedAt)}>{fmtRelative(main.lastSyncedAt)}</span>
              ) : (
                <span className="text-ink-muted">Never</span>
              )}
            </Field>
            <Field label="Data source">{dataSourceText(main)}</Field>
          </dl>
        )}
      </Card>

      {/* Membership */}
      <Card title="Membership">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-4 lg:grid-cols-1 xl:grid-cols-2">
          <Field label="Alliance">
            <AllianceTag alliance={alliance} showName />
          </Field>
          <Field label="Rank">
            <RankChip rank={member.rank} size="sm" />
          </Field>
          <Field label="Status">
            <StatusPill kind="member" value={member.status} />
          </Field>
          <Field label="Requested">{fmtDate(member.requestedAt)}</Field>
          <Field label="Approved by">
            {member.approvedBy ? member.approvedBy.name : <span className="text-ink-muted">Not yet</span>}
          </Field>
          <Field label="Joined">
            {member.approvedAt ? fmtDate(member.approvedAt) : <span className="text-ink-muted">—</span>}
          </Field>
          <Field label="Previously approved">
            {member.previouslyApproved ? <Badge tone="info">Yes</Badge> : 'No'}
          </Field>
          {member.status === 'rejected' && (
            <Field
              label="Rejected"
              className="col-span-2 lg:col-span-1 xl:col-span-2"
              hint={member.rejectedReason ? `Reason: ${member.rejectedReason}` : undefined}
            >
              {member.rejectedAt ? fmtDateTime(member.rejectedAt) : '—'}
            </Field>
          )}
          {member.status === 'left' && (
            <Field label="Left" className="col-span-2 lg:col-span-1 xl:col-span-2">
              {leftAt ? fmtDateTime(leftAt) : '—'}
            </Field>
          )}
        </dl>
      </Card>

      {me.modules.portal && (member.status === 'approved' || member.status === 'pending') && (
        <MemberPortalCard memberId={member.id} approved={member.status === 'approved'} />
      )}

      {/* Attendance summary */}
      <Card
        className="lg:col-span-2"
        title="Attendance"
        subtitle="From the answers to the event posts"
        actions={
          <Button variant="ghost" size="sm" onClick={() => onTab('attendance')}>
            Attendance tab
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        }
      >
        {!counted ? (
          <p className="text-sm text-ink-muted">
            No events yet: attendance counts from the day the member is approved.
          </p>
        ) : (
          <div className="grid gap-5 sm:grid-cols-[auto_auto_1fr] sm:items-center">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">
                Last 30 days
              </div>
              <div className="mt-1.5">
                <AttendanceRate value={attendance.rate30} />
              </div>
              <div className="mt-1 text-xs text-ink-muted">{endedIn30} events</div>
            </div>
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">
                Last 8 weeks
              </div>
              <div className="mt-1.5">
                <AttendanceRate value={attendance.rate8w} />
              </div>
              <div className="mt-1 text-xs text-ink-muted">{attendance.dots.length} events</div>
            </div>
            <div className="min-w-0 sm:pl-4">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">
                Last 8 events
              </div>
              <div className="mt-2">
                <AttendanceDots items={dotItems(row.last)} size="md" />
              </div>
              <div className="mt-1 text-xs text-ink-muted">
                Oldest on the left. Hover a dot for the event.
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* Recent gift codes */}
      {giftCodes !== null && (
        <Card
          title="Recent gift codes"
          actions={
            <Button variant="ghost" size="sm" onClick={() => onTab('gift-codes')}>
              All
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          }
        >
          {recent.length === 0 ? (
            <EmptyState icon={Gift} title="No gift codes yet." className="py-4" />
          ) : (
            <ul className="divide-y divide-line">
              {recent.map((r) => {
                const acc = accounts.find((a) => a.fid === r.fid);
                return (
                  <li
                    key={r.code + r.fid}
                    className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                  >
                    <span className="min-w-0">
                      <RouteLink
                        to={to('/gift-codes/:code', { code: r.code })}
                        className="block truncate font-mono text-[13px] font-semibold text-primary hover:underline"
                      >
                        {r.code}
                      </RouteLink>
                      <span className="block truncate text-xs text-ink-muted">
                        {acc?.nickname ?? r.fid}
                        {acc?.kind === 'farm' ? ' · farm' : ''} · {fmtRelative(r.updatedAt)}
                      </span>
                    </span>
                    <StatusPill kind="redemption" value={r.status} />
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
