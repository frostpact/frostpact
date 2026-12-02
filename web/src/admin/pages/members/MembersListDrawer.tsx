/** Quick view of a member, opened from a row of the members list. */
import { useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Copy, Ellipsis, Gift, Repeat2 } from 'lucide-react';
import clsx from 'clsx';
import type { Alliance, MemberDetail, MemberRow } from '@api/admin';
import type { Verdict } from '@api/core';
import {
  AlertChip,
  AllianceTag,
  AttendanceDots,
  AttendanceRate,
  FurnaceLabel,
  MemberAvatar,
  PermissionHint,
  RankChip,
  StatusPill,
} from '@admin/domain';
import { RouteLink } from '@admin/layout/RouteLink';
import { dotItems } from '@admin/lib/members';
import { to } from '@admin/routes';
import { feedback } from '@admin/store/ui';
import { fmtDateTime, fmtRelative } from '@shared/lib/format';
import { Drawer, Skeleton, Tooltip } from '@shared/ui';
import { GiftCodesIcon, InGameCell } from './MembersListCells';
import { MembersListMenu, type MenuEntry } from './MembersListMenu';

export interface MembersListDrawerProps {
  row: MemberRow | null;
  alliance: Alliance | undefined;
  /** From the member's page: undefined while it loads, null when the giftcodes module is off. */
  giftCodes: MemberDetail['giftCodes'] | undefined;
  onClose: () => void;
  rankEntries: MenuEntry[];
  /** can the staff member change this member's rank at all (disables the button with the reason) */
  rankVerdict: Verdict;
  moreEntries: MenuEntry[];
}

const copyFid = (fid: string) => {
  try {
    void navigator.clipboard?.writeText(fid);
  } catch {
    // Clipboard not available: the toast still shows the value.
  }
  feedback('Player ID copied', fid, 'info');
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">{label}</dt>
      <dd className="mt-0.5 min-w-0 text-[13px] text-ink">{children}</dd>
    </div>
  );
}

function Section({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-t border-line pt-4">
      <div className="mb-2.5 flex items-center justify-between gap-3">
        <h3 className="font-display text-[14px] font-semibold text-ink">{title}</h3>
        {extra}
      </div>
      {children}
    </section>
  );
}

const giftWord = (on: boolean) => (on ? 'On' : 'Off');

export function MembersListDrawer({
  row,
  alliance,
  giftCodes,
  onClose,
  rankEntries,
  rankVerdict,
  moreEntries,
}: MembersListDrawerProps) {
  // keep the last member while the drawer slides out, so the panel does not empty during the exit animation
  const last = useRef(row);
  if (row) last.current = row;
  const r = row ?? last.current;
  const accounts = r ? [...(r.main ? [r.main] : []), ...r.farms] : [];
  const results = (giftCodes ?? []).slice(0, 3);
  return (
    <Drawer
      open={!!row}
      onClose={onClose}
      title={r?.nickname ?? 'Member'}
      width={500}
      footer={
        r && (
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            <MembersListMenu
              label={`More actions for ${r.nickname}`}
              heading={r.nickname}
              entries={moreEntries}
              triggerClassName="btn-outline w-10 px-0"
              trigger={<Ellipsis className="h-4 w-4" aria-hidden />}
            />
            <PermissionHint verdict={rankVerdict}>
              <MembersListMenu
                label="Change rank"
                heading="Change rank"
                entries={rankEntries}
                triggerClassName="btn-outline"
                trigger={
                  <>
                    <Repeat2 className="h-4 w-4" aria-hidden />
                    Change rank
                  </>
                }
              />
            </PermissionHint>
            <Link to={to('/members/:id', { id: r.member.id })} className="btn-primary">
              Open full profile
              <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
          </div>
        )
      }
    >
      {r && (
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <MemberAvatar name={r.nickname} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] text-ink-muted">@{r.member.discordName}</div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <RankChip rank={r.member.rank} />
                <AllianceTag alliance={alliance} showName />
                <StatusPill kind="member" value={r.member.status} />
                {r.member.diplomat && <span className="chip bg-accent-100 text-accent-700">Diplomat</span>}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5" aria-label="Alerts">
            {r.alerts.length === 0 ? (
              <span className="text-[13px] text-ink-muted">No warnings.</span>
            ) : (
              r.alerts.map((a) => <AlertChip key={a.kind} kind={a.kind} detail={a.detail} />)
            )}
          </div>

          <Section title="Main account">
            {r.main ? (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                <Field label="Nickname">
                  <span className="block truncate" title={r.main.nickname}>
                    {r.main.nickname}
                  </span>
                </Field>
                <Field label="Player ID">
                  <span className="inline-flex items-center gap-1">
                    <span className="font-mono">{r.main.fid}</span>
                    <Tooltip label="Copy Player ID">
                      <button
                        type="button"
                        onClick={() => r.main && copyFid(r.main.fid)}
                        aria-label="Copy Player ID"
                        className="rounded-md p-1 text-ink-faint transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                    </Tooltip>
                  </span>
                </Field>
                <Field label="Furnace">
                  <FurnaceLabel level={r.main.furnaceLevel} showRaw />
                </Field>
                <Field label="State">{r.main.state ?? <span className="text-ink-faint">?</span>}</Field>
                <Field label="In game">
                  <InGameCell main={r.main} ownTag={alliance?.tag} />
                </Field>
                <Field label="Gift codes">
                  <span
                    className={clsx(
                      'inline-flex items-center gap-1.5 font-medium',
                      r.main.giftcodesEnabled ? 'text-ink' : 'text-ink-muted',
                    )}
                  >
                    <Gift
                      className={clsx(
                        'h-3.5 w-3.5',
                        r.main.giftcodesEnabled ? 'text-accent-600' : 'text-ink-faint',
                      )}
                      aria-hidden
                    />
                    {giftWord(r.main.giftcodesEnabled)}
                  </span>
                </Field>
                <Field label="Last synced">
                  {r.main.lastSyncedAt ? (
                    <Tooltip label={fmtDateTime(r.main.lastSyncedAt)}>
                      <span>{fmtRelative(r.main.lastSyncedAt)}</span>
                    </Tooltip>
                  ) : (
                    <span className="text-ink-muted">Never synced</span>
                  )}
                </Field>
                <Field label="Data source">
                  {r.main.dataSource === 'manual' ? 'Entered by hand' : 'Whiteout Stats'}
                </Field>
              </dl>
            ) : (
              <p className="text-[13px] text-ink-muted">No main account registered.</p>
            )}
          </Section>

          <Section
            title={`Farm accounts (${r.farms.length})`}
            extra={r.giftTotal > 0 ? <GiftCodesIcon on={r.giftOn} total={r.giftTotal} /> : undefined}
          >
            {r.farms.length === 0 ? (
              <p className="text-[13px] text-ink-muted">No farm accounts.</p>
            ) : (
              <ul className="m-0 list-none divide-y divide-line rounded-xl border border-line p-0">
                {r.farms.map((f) => (
                  <li key={f.fid} className="flex items-center gap-3 px-3 py-2">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-ink">{f.nickname}</span>
                      <span className="block font-mono text-[11px] text-ink-faint">
                        {f.fid}
                        {f.state ? ` · State ${f.state}` : ''}
                      </span>
                    </span>
                    <span
                      className={clsx(
                        'chip',
                        f.giftcodesEnabled
                          ? 'bg-accent-100 text-accent-700'
                          : 'bg-surface-muted text-ink-muted',
                      )}
                    >
                      <Gift className="h-3 w-3" aria-hidden />
                      {giftWord(f.giftcodesEnabled)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section
            title="Attendance"
            extra={
              <RouteLink to="/attendance" className="text-xs font-medium text-accent-700 hover:underline">
                Open attendance
              </RouteLink>
            }
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                  Last 8 events
                </div>
                <AttendanceDots items={dotItems(r.last)} size="md" />
              </div>
              <div className="text-right">
                <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                  30 days
                </div>
                <AttendanceRate value={r.rate30} />
              </div>
            </div>
          </Section>

          {giftCodes !== null && (
            <Section title="Last gift codes">
              {giftCodes === undefined ? (
                <Skeleton className="h-10 w-full" />
              ) : results.length === 0 ? (
                <p className="text-[13px] text-ink-muted">No gift code results yet.</p>
              ) : (
                <ul className="m-0 list-none space-y-2 p-0">
                  {results.map((red) => {
                    const account = accounts.find((a) => a.fid === red.fid);
                    return (
                      <li key={red.code + red.fid} className="flex items-center gap-3">
                        <span className="min-w-0 flex-1">
                          <RouteLink
                            to={to('/gift-codes/:code', { code: red.code })}
                            className="font-mono text-[13px] font-semibold text-primary hover:underline"
                          >
                            {red.code}
                          </RouteLink>
                          <span className="block truncate text-[11px] text-ink-muted">
                            {account?.kind === 'farm' ? 'Farm' : 'Main'} · {account?.nickname ?? red.fid} ·{' '}
                            {fmtRelative(red.updatedAt)}
                          </span>
                        </span>
                        <StatusPill kind="redemption" value={red.status} />
                      </li>
                    );
                  })}
                </ul>
              )}
            </Section>
          )}
        </div>
      )}
    </Drawer>
  );
}

export default MembersListDrawer;
