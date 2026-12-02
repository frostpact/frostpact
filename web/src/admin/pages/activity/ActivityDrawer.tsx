import type { ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { ActivityEntry, Alliance } from '@api/admin';
import { AllianceTag } from '@admin/domain';
import { RouteLink } from '@admin/layout/RouteLink';
import { to } from '@admin/routes';
import { fmtDateTime } from '@shared/lib/format';
import { Badge, Drawer } from '@shared/ui';
import { ACTIVITY_GROUPS, describe, groupOf, viaText } from './ActivityModel';

function Row({ k, children, mono }: { k: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-3 border-b border-line py-2.5 last:border-0">
      <dt className="text-xs font-medium text-ink-muted">{k}</dt>
      <dd className={mono ? 'break-words font-mono text-[13px] text-ink' : 'break-words text-sm text-ink'}>
        {children}
      </dd>
    </div>
  );
}

export interface ActivityDrawerProps {
  entry: ActivityEntry | null;
  alliance: Alliance | undefined;
  onClose: () => void;
}

/** The details of one row of the log; the member it is about opens when the staff member can see them. */
export function ActivityDrawer({ entry: e, alliance, onClose }: ActivityDrawerProps) {
  const desc = e ? describe(e) : null;
  const group = e ? ACTIVITY_GROUPS.find((g) => g.key === groupOf(e.action))?.label : '';
  const via = e ? viaText(e.via) : null;
  return (
    <Drawer
      open={!!e}
      onClose={onClose}
      title="Activity details"
      width={460}
      footer={
        e?.targetMemberId ? (
          <RouteLink to={to('/members/:id', { id: e.targetMemberId })} className="btn-outline btn-sm">
            Open {e.targetText}
            <ArrowUpRight className="h-3.5 w-3.5" />
          </RouteLink>
        ) : (
          <button type="button" className="btn-outline btn-sm" onClick={onClose}>
            Close
          </button>
        )
      }
    >
      {e && desc && (
        <>
          <p className="mb-4 rounded-xl bg-surface-muted p-3 text-sm leading-relaxed text-ink">
            {desc.system ? (
              <>
                <span className="font-semibold">system:</span> {desc.text}
              </>
            ) : (
              <>
                <span className="font-semibold">{desc.actor}</span> {desc.text}
              </>
            )}
          </p>
          <dl>
            <Row k="Group">{group}</Row>
            <Row k="Action" mono>
              {e.action}
            </Row>
            <Row k="When (UTC)">{fmtDateTime(e.at)}</Row>
            <Row k="Actor">{e.actor.id === 'system' ? 'system' : e.actor.name}</Row>
            <Row k="Target">{e.targetText || '—'}</Row>
            <Row k="Alliance">{alliance ? <AllianceTag alliance={alliance} showName /> : 'No alliance'}</Row>
            <Row k="From">{via !== null ? <Badge tone="neutral">{via}</Badge> : 'Discord'}</Row>
          </dl>
          <h3 className="mb-1 mt-5 font-display text-sm font-semibold text-ink">Details</h3>
          {Object.keys(e.details).length === 0 ? (
            <p className="text-sm text-ink-muted">This entry has no extra details.</p>
          ) : (
            <dl className="rounded-xl border border-line px-3">
              {Object.entries(e.details).map(([k, v]) => (
                <Row key={k} k={k} mono>
                  {String(v)}
                </Row>
              ))}
            </dl>
          )}
        </>
      )}
    </Drawer>
  );
}
