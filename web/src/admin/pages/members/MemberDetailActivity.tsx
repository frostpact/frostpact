/**
 * Activity tab of the member page: the log rows about this member, newest first. An R4 or R5 sees those of their
 * alliance; an Admin every one.
 */
import {
  Activity,
  ArrowLeftRight,
  CalendarCheck,
  CircleCheck,
  Link2,
  LogOut,
  Medal,
  Shield,
  ShieldOff,
  UserMinus,
  UserPlus,
  UserX,
  type LucideIcon,
} from 'lucide-react';
import clsx from 'clsx';
import type { ActivityEntry } from '@api/admin';
import { RouteLink } from '@admin/layout/RouteLink';
import { describe as sentence, viaText } from '@admin/pages/activity/ActivityModel';
import { fmtDateTime, fmtRelative } from '@shared/lib/format';
import { Badge, EmptyState } from '@shared/ui';

const s = (v: unknown) => (v === undefined || v === null || v === '' ? '?' : String(v));

export function describe(e: ActivityEntry): { text: string; icon: LucideIcon; tone: string } {
  const d = e.details;
  switch (e.action) {
    case 'member.approved':
      return {
        text: `Approved in ${s(d.alliance)} as ${s(d.rank)}`,
        icon: CircleCheck,
        tone: 'bg-success/10 text-success',
      };
    case 'member.added':
      return {
        text: `Registered in ${s(d.alliance)} as ${s(d.rank)} by staff${d.source === 'manual' ? ' (data entered by hand)' : ''}`,
        icon: UserPlus,
        tone: 'bg-success/10 text-success',
      };
    case 'member.rejected':
      return {
        text: `Request rejected${d.reason ? `: ${s(d.reason)}` : ''}`,
        icon: UserX,
        tone: 'bg-danger/10 text-danger',
      };
    case 'member.rank':
      return {
        text: `Rank changed from ${s(d.from)} to ${s(d.to)}`,
        icon: Medal,
        tone: 'bg-accent-100 text-primary',
      };
    case 'member.transferred':
      return {
        text: `Moved from ${s(d.from)} to ${s(d.to)} (rank reset to R1)`,
        icon: ArrowLeftRight,
        tone: 'bg-accent-100 text-primary',
      };
    case 'member.removed':
      return {
        text: `Removed from the alliance${d.alliance ? ` (${s(d.alliance)})` : ''}`,
        icon: UserMinus,
        tone: 'bg-danger/10 text-danger',
      };
    case 'member.left':
      return { text: 'Left the server', icon: LogOut, tone: 'bg-surface-muted text-ink-muted' };
    case 'member.diplomat_added':
      return { text: 'Given the Diplomat role', icon: Shield, tone: 'bg-accent-100 text-primary' };
    case 'member.diplomat_removed':
      return { text: 'Diplomat role taken', icon: ShieldOff, tone: 'bg-surface-muted text-ink-muted' };
    case 'event.attendance':
      return {
        text: `Marked ${d.present === true ? 'present' : 'absent'} at ${s(d.event)}`,
        icon: CalendarCheck,
        tone: d.present === true ? 'bg-success/10 text-success' : 'bg-surface-muted text-ink-muted',
      };
    case 'portal.link.created':
    case 'portal.discord.linked':
    case 'portal.sessions.revoked': {
      // The same sentences as the Activity page, with the first letter up: this tab names no actor in the text.
      const text = sentence(e).text;
      return {
        text: text.charAt(0).toUpperCase() + text.slice(1),
        icon: e.action === 'portal.sessions.revoked' ? LogOut : Link2,
        tone: 'bg-accent-100 text-primary',
      };
    }
    default:
      return { text: e.action, icon: Activity, tone: 'bg-surface-muted text-ink-muted' };
  }
}

export default function MemberDetailActivity({ entries }: { entries: ActivityEntry[] }) {
  if (entries.length === 0) {
    return (
      <div className="card">
        <EmptyState
          icon={Activity}
          title="No activity for this member yet."
          text="Approvals, rank changes, moves and removals show here."
        />
      </div>
    );
  }

  return (
    <div className="card p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-base font-semibold text-ink">
          History <span className="text-sm font-normal text-ink-muted">({entries.length})</span>
        </h2>
        <RouteLink to="/activity" className="text-xs font-medium text-ink-muted hover:text-primary">
          All activity
        </RouteLink>
      </div>
      <ol className="relative space-y-0">
        {entries.map((e, i) => {
          const { text, icon: Icon, tone } = describe(e);
          const via = viaText(e.via);
          return (
            <li key={e.id} className="relative flex gap-3 pb-4 last:pb-0">
              {i < entries.length - 1 && (
                <span aria-hidden className="absolute left-[15px] top-8 bottom-0 w-px bg-line" />
              )}
              <span
                className={clsx(
                  'relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full',
                  tone,
                )}
              >
                <Icon className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1 pt-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                  <p className="min-w-0 break-words text-sm font-medium text-ink">{text}</p>
                  <time dateTime={e.at} title={fmtDateTime(e.at)} className="shrink-0 text-xs text-ink-muted">
                    {fmtRelative(e.at)}
                  </time>
                </div>
                <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                  <span>
                    by <span className="font-medium text-ink">{e.actor.name}</span> · {fmtDateTime(e.at)} ·{' '}
                    <code className="font-mono text-[11px] text-ink-faint">{e.action}</code>
                  </span>
                  {via !== null && <Badge tone="neutral">{via}</Badge>}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
