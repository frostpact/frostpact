import type { ReactNode } from 'react';
import clsx from 'clsx';
import { CalendarClock, ChevronRight, CircleCheck, Gift, History, Trophy } from 'lucide-react';
import type {
  ActivityEntry,
  Alliance,
  AnswerCounts,
  AttendanceState,
  LeaderItem,
  Member,
  MemberAlert,
  Overview,
} from '@api/admin';
import {
  AlertChip,
  AllianceTag,
  ATTENDANCE_LABEL,
  AttendanceDotGlyph,
  AttendanceDots,
  AttendanceRate,
  MemberAvatar,
  RankChip,
  StatusPill,
} from '@admin/domain';
import { RouteLink } from '@admin/layout/RouteLink';
import { ATTENTION_LINK } from '@admin/lib/members';
import { isReleased, to } from '@admin/routes';
import { fmtDateShort, fmtNum, fmtRelative, fmtTime, fmtWeekday } from '@shared/lib/format';
import { Badge, Card, EmptyState } from '@shared/ui';
import { auditSentence } from './OverviewSentence';

// ---------- shared bits ----------

/** "View all" only towards a page of this release. */
const viewAll = (path: string, label = 'View all') =>
  isReleased(path) ? (
    <RouteLink
      to={path}
      className="inline-flex items-center gap-0.5 whitespace-nowrap text-[13px] font-medium text-primary hover:text-primary-500"
    >
      {label}
      <ChevronRight className="h-3.5 w-3.5" aria-hidden />
    </RouteLink>
  ) : undefined;

const panelTitle = (text: string, extra?: ReactNode) => (
  <span className="inline-flex flex-wrap items-center gap-2">
    {text}
    {extra}
  </span>
);

/** Horizontal stacked bar: every segment carries a count in the legend, so colour is never the only signal. */
function StackedBar({
  parts,
  label,
}: {
  parts: { key: string; value: number; className: string }[];
  label: string;
}) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  return (
    <div
      className="flex h-2 w-full overflow-hidden rounded-full bg-surface-muted"
      role="img"
      aria-label={label}
    >
      {total > 0 &&
        parts
          .filter((p) => p.value > 0)
          .map((p) => (
            <span
              key={p.key}
              className={clsx('h-full', p.className)}
              style={{ width: `${(p.value / total) * 100}%` }}
            />
          ))}
    </div>
  );
}

/** The detail of a chip: the departure of a `left` comes as an ISO time. */
const alertDetail = (a: MemberAlert) => (a.kind === 'left' && a.detail ? fmtRelative(a.detail) : a.detail);

// ---------- Needs attention ----------

export interface AttentionItem {
  member: Member;
  nickname: string;
  alliance: Alliance | undefined;
  alerts: MemberAlert[];
}

/** A repeating event with no occurrence queued: the staff who can edit it is told how to fix it. */
export type StalledItem = Overview['stalledEvents'][number];

export function OverviewNeedsAttention({
  items,
  stalled = [],
  showAlliance,
}: {
  items: AttentionItem[];
  stalled?: StalledItem[];
  showAlliance: boolean;
}) {
  const shown = items.slice(0, 6);
  const total = items.length + stalled.length;
  return (
    <Card
      className="h-full"
      padded={false}
      title={panelTitle('Needs attention', total > 0 ? <Badge tone="warning">{total}</Badge> : null)}
      subtitle="Alliance in game, requests waiting 48 h or more, members who left in the last 14 days."
      actions={items.length > 0 ? viewAll(ATTENTION_LINK) : undefined}
    >
      {stalled.length > 0 && (
        <ul className="divide-y divide-line px-2 pt-2">
          {stalled.map((ev) => (
            <li key={ev.id}>
              <RouteLink
                to={to('/events/:id', { id: ev.id })}
                className="group flex items-start gap-3 rounded-xl px-3 py-3 transition-colors hover:bg-surface-muted"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-warning text-lg">
                  {ev.emoji}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-ink">{ev.name}</span>
                  <span className="block text-[13px] text-ink-muted">
                    No next occurrence: the bot will not announce it again. Open Edit and press Save changes.
                  </span>
                </span>
              </RouteLink>
            </li>
          ))}
        </ul>
      )}
      {shown.length === 0 && stalled.length > 0 ? null : shown.length === 0 ? (
        <EmptyState
          icon={CircleCheck}
          title="Nothing needs attention."
          text="No alliance mismatch, no request older than 48 h and nobody left in the last 14 days."
          className="py-8"
        />
      ) : (
        <ul className="divide-y divide-line px-2 pb-2 pt-2">
          {shown.map((it) => (
            <li key={it.member.id}>
              <RouteLink
                to={to('/members/:id', { id: it.member.id })}
                className="group flex items-start gap-3 rounded-xl px-3 py-3 transition-colors hover:bg-surface-muted"
              >
                <MemberAvatar name={it.nickname} size="md" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-semibold text-ink">{it.nickname}</span>
                    {it.member.status === 'approved' && <RankChip rank={it.member.rank} size="sm" />}
                    {showAlliance && <AllianceTag alliance={it.alliance} />}
                  </span>
                  <span className="mt-1.5 flex flex-wrap gap-1.5">
                    {it.alerts.map((a) => (
                      <AlertChip key={a.kind} kind={a.kind} detail={alertDetail(a)} />
                    ))}
                  </span>
                </span>
              </RouteLink>
            </li>
          ))}
        </ul>
      )}
      {items.length > shown.length && (
        <div className="border-t border-line px-5 py-3 text-[13px] text-ink-muted">
          {items.length - shown.length} more
          {isReleased('/members') ? <> · {viewAll('/members', 'Open members')}</> : null}
        </div>
      )}
    </Card>
  );
}

// ---------- Next events ----------

export interface NextEventItem {
  item: Overview['nextEvents'][number];
  alliance: Alliance | undefined;
}
const ANSWER_PARTS: { key: keyof AnswerCounts; state: AttendanceState; className: string }[] = [
  { key: 'going', state: 'going', className: 'bg-att-going' },
  { key: 'maybe', state: 'maybe', className: 'bg-amber-400' },
  { key: 'notgoing', state: 'notgoing', className: 'bg-att-notgoing' },
  { key: 'noanswer', state: 'noanswer', className: 'bg-att-noanswer' },
];

export function OverviewNextEvents({
  items,
  showAlliance,
}: {
  items: NextEventItem[];
  showAlliance: boolean;
}) {
  return (
    <Card
      className="h-full"
      padded={false}
      title="Next events"
      subtitle="Answers to the event post in Discord."
      actions={viewAll('/events')}
    >
      {items.length === 0 ? (
        <EmptyState
          icon={CalendarClock}
          title="No upcoming events."
          text="Active events will show their next occurrence here."
          className="py-8"
        />
      ) : (
        <ul className="divide-y divide-line px-2 pb-2 pt-2">
          {items.map(({ item: { event, occurrence, counts, linked }, alliance }) => {
            const total = counts.going + counts.maybe + counts.notgoing + counts.noanswer;
            const body = (
              <>
                <span className="flex items-start gap-3">
                  <span
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-50 text-xl"
                    aria-hidden
                  >
                    {event.emoji}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="truncate text-sm font-semibold text-ink">{event.name}</span>
                      {showAlliance &&
                        (event.allianceId ? (
                          <AllianceTag alliance={alliance} />
                        ) : (
                          <Badge tone="primary">State</Badge>
                        ))}
                      {occurrence.status === 'posted' && <StatusPill kind="occurrence" value="posted" />}
                    </span>
                    <span className="mt-0.5 block text-[13px] text-ink-muted">
                      {fmtWeekday(occurrence.startsAt)}, {fmtTime(occurrence.startsAt)} ·{' '}
                      <span className="text-ink">{fmtRelative(occurrence.startsAt)}</span>
                    </span>
                  </span>
                </span>
                {occurrence.options.length === 0 ? (
                  <span className="mt-2.5 block pl-[52px] text-xs text-ink-faint">
                    No answer buttons on this event.
                  </span>
                ) : (
                  <span className="mt-2.5 block pl-[52px]">
                    <StackedBar
                      parts={ANSWER_PARTS.map((p) => ({
                        key: p.key,
                        value: counts[p.key],
                        className: p.className,
                      }))}
                      label={ANSWER_PARTS.map((p) => `${ATTENDANCE_LABEL[p.state]} ${counts[p.key]}`).join(
                        ', ',
                      )}
                    />
                    <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-muted">
                      {ANSWER_PARTS.map((p) => (
                        <span key={p.key} className="inline-flex items-center gap-1.5">
                          <AttendanceDotGlyph state={p.state} size="sm" />
                          {ATTENDANCE_LABEL[p.state]}{' '}
                          <span className="font-semibold tabular-nums text-ink">{counts[p.key]}</span>
                        </span>
                      ))}
                      <span className="tabular-nums text-ink-faint">of {total}</span>
                    </span>
                  </span>
                )}
              </>
            );
            const cls = 'group block rounded-xl px-3 py-3 transition-colors hover:bg-surface-muted';
            return (
              <li key={`${event.id}-${occurrence.startsAt}`}>
                {linked && occurrence.id !== null ? (
                  <RouteLink
                    to={to('/events/:id/occurrences/:occurrenceId', {
                      id: event.id,
                      occurrenceId: occurrence.id,
                    })}
                    className={cls}
                  >
                    {body}
                  </RouteLink>
                ) : (
                  <div className={cls}>{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

// ---------- Latest gift code ----------

const GC_PARTS = [
  { key: 'success', label: 'Redeemed', className: 'bg-success' },
  { key: 'already_claimed', label: 'Already claimed', className: 'bg-accent-300' },
  { key: 'pending', label: 'Pending', className: 'bg-line-strong' },
  { key: 'failed', label: 'Failed', className: 'bg-danger' },
] as const;

export function OverviewLatestGiftCode({ latest }: { latest: Overview['latestGiftCode'] }) {
  return (
    <Card
      className="h-full"
      title="Latest gift code"
      subtitle="Codes found automatically or added by staff."
      actions={viewAll('/gift-codes')}
    >
      {!latest ? (
        <EmptyState
          icon={Gift}
          title="No gift codes yet."
          text="The bot reads new codes every 20 minutes. Staff can also add one by hand."
          className="py-6"
        />
      ) : (
        (() => {
          const { code, previous } = latest;
          const shownTotal = GC_PARTS.reduce((n, p) => n + code.counts[p.key], 0);
          return (
            <div>
              <RouteLink
                to={to('/gift-codes/:code', { code: code.code })}
                className="group flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface-muted/50 px-4 py-3 transition-colors hover:border-accent-300"
              >
                <span className="min-w-0">
                  <span className="block break-all font-mono text-lg font-bold tracking-wide text-primary">
                    {code.code}
                  </span>
                  <span className="mt-0.5 block text-xs text-ink-muted">
                    {code.source === 'auto'
                      ? 'Found automatically'
                      : `Added by ${code.addedBy?.name ?? 'staff'}`}{' '}
                    · {fmtRelative(code.firstSeenAt)}
                  </span>
                </span>
                <StatusPill kind="giftcode" value={code.status} />
              </RouteLink>
              {code.status === 'validating' ? (
                <p className="mt-4 text-[13px] text-ink-muted">
                  Checking the code with a test account. Redemptions start when the code is confirmed.
                </p>
              ) : code.status === 'invalid' ? (
                <p className="mt-4 text-[13px] text-ink-muted">
                  The game says this code is not valid. Nothing to redeem.
                </p>
              ) : shownTotal === 0 ? (
                <p className="mt-4 text-[13px] text-ink-muted">
                  No accounts with gift codes on in this view.
                </p>
              ) : (
                <div className="mt-4">
                  <StackedBar
                    parts={GC_PARTS.map((p) => ({
                      key: p.key,
                      value: code.counts[p.key],
                      className: p.className,
                    }))}
                    label={GC_PARTS.map((p) => `${p.label} ${code.counts[p.key]}`).join(', ')}
                  />
                  <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {GC_PARTS.map((p) => (
                      <div key={p.key} className="rounded-xl bg-surface-muted/60 px-3 py-2">
                        <dt className="flex items-center gap-1.5 text-[11px] text-ink-muted">
                          <span className={clsx('h-2 w-2 rounded-full', p.className)} aria-hidden />
                          {p.label}
                        </dt>
                        <dd className="mt-0.5 font-display text-lg font-bold tabular-nums text-ink">
                          {fmtNum(code.counts[p.key])}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
              {code.hidden > 0 && (
                <p className="mt-3 text-xs text-ink-faint">
                  {fmtNum(code.hidden)} accounts of other alliances are not shown.
                </p>
              )}
              {previous.length > 0 && (
                <div className="mt-5 border-t border-line pt-4">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
                    Previous codes
                  </h4>
                  <ul className="mt-1 divide-y divide-line">
                    {previous.map((p) => (
                      <li key={p.code}>
                        <RouteLink
                          to={to('/gift-codes/:code', { code: p.code })}
                          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg py-2.5 transition-colors hover:bg-surface-muted"
                        >
                          <span className="min-w-0 flex-1 truncate font-mono text-[13px] font-semibold text-ink">
                            {p.code}
                          </span>
                          <span className="text-xs tabular-nums text-ink-muted">
                            <span className="font-semibold text-ink">{fmtNum(p.redeemed)}</span> redeemed
                          </span>
                        </RouteLink>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          );
        })()
      )}
    </Card>
  );
}

// ---------- Attendance leaders ----------

function LeaderRow({ it, pos }: { it: LeaderItem; pos?: number }) {
  const dots = it.dots.map((d) => ({
    state: d.state,
    label: `${d.eventName} · ${fmtDateShort(d.startsAt)} · ${ATTENDANCE_LABEL[d.state]}`,
  }));
  return (
    <li>
      <RouteLink
        to={to('/members/:id', { id: it.memberId })}
        className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-surface-muted"
      >
        {pos !== undefined && (
          <span className="w-4 shrink-0 text-center text-xs font-semibold tabular-nums text-ink-faint">
            {pos}
          </span>
        )}
        <MemberAvatar name={it.nickname} size="sm" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium text-ink">{it.nickname}</span>
            <span className="ml-auto shrink-0 text-[11px] tabular-nums text-ink-faint">
              {it.eligible} events
            </span>
          </span>
          <span className="mt-1.5 flex min-w-0 items-center justify-between gap-3">
            <span className="min-w-0 overflow-hidden">
              <AttendanceDots items={dots} />
            </span>
            <AttendanceRate value={it.rate} size="sm" />
          </span>
        </span>
      </RouteLink>
    </li>
  );
}

export function OverviewAttendance({ top, low }: Overview['leaders']) {
  return (
    <Card
      className="h-full"
      padded={false}
      title="Attendance, last 30 days"
      subtitle="Present at ended events, or Going when not marked yet."
      actions={viewAll('/attendance', 'Open attendance')}
    >
      {top.length === 0 ? (
        <EmptyState
          icon={Trophy}
          title="No ended events in the last 30 days."
          text="Attendance shows up after the first event ends."
          className="py-8"
        />
      ) : (
        <div className="grid gap-x-4 px-2 pb-3 pt-2 xl:grid-cols-2">
          <section>
            <h4 className="px-3 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
              Top attendees
            </h4>
            <ul>
              {top.map((it, i) => (
                <LeaderRow key={it.memberId} it={it} pos={i + 1} />
              ))}
            </ul>
          </section>
          <section className="mt-3 border-t border-line pt-3 xl:mt-0 xl:border-l xl:border-t-0 xl:pl-4 xl:pt-0">
            <h4 className="px-3 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
              Lowest attendance
            </h4>
            {low.length === 0 ? (
              <p className="px-3 py-3 text-[13px] text-ink-muted">
                Nobody with at least 4 events below the top list.
              </p>
            ) : (
              <ul>
                {low.map((it) => (
                  <LeaderRow key={it.memberId} it={it} />
                ))}
              </ul>
            )}
            <p className="px-3 pt-1 text-[11px] text-ink-faint">
              Only members with at least 4 events they could attend.
            </p>
          </section>
        </div>
      )}
    </Card>
  );
}

// ---------- Recent activity ----------

export function OverviewActivity({ entries }: { entries: ActivityEntry[] }) {
  return (
    <Card
      className="h-full"
      padded={false}
      title="Recent activity"
      subtitle="What staff and the bot changed."
      actions={viewAll('/activity')}
    >
      {entries.length === 0 ? (
        <EmptyState
          icon={History}
          title="No activity yet."
          text="Approvals, rank changes, events and gift codes show up here."
          className="py-8"
        />
      ) : (
        <ol className="px-5 pb-4 pt-3">
          {entries.map((e, i) => (
            <li key={e.id} className="relative flex gap-3 pb-4 last:pb-0">
              {i < entries.length - 1 && (
                <span className="absolute left-[5px] top-4 h-full w-px bg-line" aria-hidden />
              )}
              <span
                className={clsx(
                  'relative mt-1.5 h-[11px] w-[11px] shrink-0 rounded-full ring-4 ring-surface',
                  e.actor.id === 'system' ? 'bg-ink-faint' : 'bg-accent-400',
                )}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] leading-snug text-ink-muted">{auditSentence(e)}</span>
                <span className="mt-0.5 block text-[11px] text-ink-faint">
                  <time dateTime={e.at} title={`${fmtDateShort(e.at)}, ${fmtTime(e.at)}`}>
                    {fmtRelative(e.at)}
                  </time>
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
