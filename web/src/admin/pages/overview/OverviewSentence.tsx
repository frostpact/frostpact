import type { ReactNode } from 'react';
import type { ActivityEntry } from '@api/admin';
import { RouteLink } from '@admin/layout/RouteLink';
import { to } from '@admin/routes';
import { fmtDateShort } from '@shared/lib/format';

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));

/** One audit entry written as a sentence, e.g. "Dax approved IceBreaker as R2". */
export function auditSentence(e: ActivityEntry): ReactNode {
  const actor = <strong className="font-semibold text-ink">{e.actor.name}</strong>;
  const target = e.targetMemberId ? (
    <RouteLink
      to={to('/members/:id', { id: e.targetMemberId })}
      className="font-semibold text-ink underline-offset-4 hover:text-primary hover:underline"
    >
      {e.targetText}
    </RouteLink>
  ) : (
    <strong className="font-semibold text-ink">{e.targetText}</strong>
  );
  const d = e.details;
  switch (e.action) {
    case 'member.approved':
      return (
        <>
          {actor} approved {target}
          {d.rank ? <> as {str(d.rank)}</> : null}
        </>
      );
    case 'member.rejected':
      return (
        <>
          {actor} rejected {target}
          {d.reason ? <>: “{str(d.reason)}”</> : null}
        </>
      );
    case 'member.added':
      return (
        <>
          {actor} added {target}
          {d.rank ? <> as {str(d.rank)}</> : null}
        </>
      );
    case 'member.rank':
      return (
        <>
          {actor} changed the rank of {target} from {str(d.from)} to {str(d.to)}
        </>
      );
    case 'member.transferred':
      return (
        <>
          {actor} moved {target} from {str(d.from)} to {str(d.to)}
        </>
      );
    case 'member.removed':
      return (
        <>
          {actor} removed {target} from the alliance
        </>
      );
    case 'member.left':
      return <>{target} left the server</>;
    case 'member.diplomat_added':
      return (
        <>
          {actor} gave {target} the Diplomat role
        </>
      );
    case 'member.diplomat_removed':
      return (
        <>
          {actor} removed the Diplomat role from {target}
        </>
      );
    case 'event.create':
      return (
        <>
          {actor} created the event {target}
        </>
      );
    case 'event.edit':
      return (
        <>
          {actor} edited {target}
        </>
      );
    case 'event.pause':
      return (
        <>
          {actor} paused {target}
        </>
      );
    case 'event.resume':
      return (
        <>
          {actor} resumed {target}
        </>
      );
    case 'event.skip':
      return (
        <>
          {actor} skipped {target}
          {d.skipped ? <> on {fmtDateShort(str(d.skipped))}</> : null}
        </>
      );
    case 'event.delete':
      return (
        <>
          {actor} deleted {target}
        </>
      );
    case 'giftcode.add':
      return (
        <>
          {actor} added the gift code <span className="font-mono font-semibold text-ink">{e.targetText}</span>
        </>
      );
    case 'giftcode.pause':
      return (
        <>
          {actor} paused the gift code queue{d.reason ? <>: “{str(d.reason)}”</> : null}
        </>
      );
    case 'giftcode.resume':
      return <>{actor} resumed the gift code queue</>;
    case 'donations.update':
      return <>{actor} updated the donations panel</>;
    case 'alliance.add':
      return (
        <>
          {actor} added the alliance {target}
        </>
      );
    case 'alliance.archive':
      return (
        <>
          {actor} archived the alliance {target}
        </>
      );
    case 'setup.apply':
      return (
        <>
          {actor} ran the setup for {target}
        </>
      );
    default:
      return (
        <>
          {actor} · <span className="font-mono text-xs">{e.action}</span> · {target}
        </>
      );
  }
}
