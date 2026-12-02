/**
 * Alliances (/alliances, Admins only): every alliance with its members by rank; an
 * alliance added or archived with AllianceService, as /alliance on Discord. Both change the real server: an archive
 * wants the tag typed to confirm.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Archive, Building2, Plus, ShieldCheck, Users } from 'lucide-react';
import type { Alliance, Rank } from '@api/admin';
import { useAlliances } from '@admin/api/queries';
import { AllianceTag, StatusPill } from '@admin/domain';
import { PageError } from '@admin/layout/PageState';
import { fmtDate, fmtNum } from '@shared/lib/format';
import { Badge, EmptyState, KpiCard, PageHeader, Skeleton } from '@shared/ui';
import { AlliancesAddModal } from './AlliancesAddModal';
import { AlliancesArchiveDialog } from './AlliancesArchiveDialog';

const RANKS: Rank[] = ['R1', 'R2', 'R3', 'R4', 'R5'];
const KIND_LABEL: Record<Alliance['kind'], string> = { main: 'Main', sister: 'Sister', academy: 'Academy' };
const none: Record<Rank, number> = { R1: 0, R2: 0, R3: 0, R4: 0, R5: 0 };

function RankBars({ counts }: { counts: Record<Rank, number> }) {
  const max = Math.max(1, ...RANKS.map((r) => counts[r]));
  return (
    <div className="space-y-1.5" aria-label="Members by rank">
      {RANKS.map((r) => (
        <div key={r} className="grid grid-cols-[28px_minmax(0,1fr)_28px] items-center gap-2 text-xs">
          <span className="font-display font-bold text-ink-muted">{r}</span>
          <span className="h-2 overflow-hidden rounded-full bg-surface-muted">
            <span
              className="block h-full rounded-full bg-accent-400"
              style={{ width: `${(counts[r] / max) * 100}%` }}
            />
          </span>
          <span className="text-right tabular-nums text-ink">{counts[r]}</span>
        </div>
      ))}
    </div>
  );
}

const stats = (a: Alliance) => {
  const counts = a.ranks ?? none;
  return { total: a.approvedMembers ?? 0, counts, staff: counts.R4 + counts.R5 };
};

export default function AlliancesPage() {
  const query = useAlliances();
  const [adding, setAdding] = useState(false);
  const [archiving, setArchiving] = useState<Alliance | null>(null);

  if (query.isPending) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (query.isError) return <PageError error={query.error} retry={() => void query.refetch()} />;
  const alliances = query.data;
  const active = alliances.filter((a) => a.status === 'active');
  const totalMembers = active.reduce((n, a) => n + stats(a).total, 0);
  const totalStaff = active.reduce((n, a) => n + stats(a).staff, 0);
  const sorted = [...alliances].sort((a, b) =>
    a.status === b.status
      ? a.kind === 'main'
        ? -1
        : b.kind === 'main'
          ? 1
          : a.tag.localeCompare(b.tag)
      : a.status === 'active'
        ? -1
        : 1,
  );

  return (
    <div>
      <PageHeader
        title="Alliances"
        count={alliances.length}
        subtitle="Each alliance has its own category, roles and channels on Discord."
        actions={
          <button type="button" className="btn-primary" onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" />
            Add alliance
          </button>
        }
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <KpiCard icon={Building2} value={active.length} label="Active alliances" />
        <KpiCard icon={Users} value={fmtNum(totalMembers)} label="Members" tone="primary" />
        <KpiCard icon={ShieldCheck} value={totalStaff} label="Staff (R4 and R5)" tone="neutral" />
      </div>

      {sorted.length === 0 ? (
        <div className="card">
          <EmptyState icon={Building2} title="No alliances yet." text="Add the first alliance to start." />
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {sorted.map((a) => {
            const s = stats(a);
            const archived = a.status === 'archived';
            return (
              <article key={a.id} className={`card flex flex-col p-5 ${archived ? 'opacity-80' : ''}`}>
                <header className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <AllianceTag alliance={a} />
                    <h2 className="mt-2 truncate font-display text-lg font-semibold text-ink">{a.name}</h2>
                    <p className="mt-0.5 text-[13px] text-ink-muted">
                      State {a.state} · created {fmtDate(a.createdAt)}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <StatusPill kind="alliance" value={a.status} />
                    <Badge tone={a.kind === 'main' ? 'primary' : 'accent'}>{KIND_LABEL[a.kind]}</Badge>
                  </div>
                </header>
                <div className="mt-4 grid grid-cols-2 gap-3 text-center">
                  <div className="rounded-xl bg-surface-muted p-3">
                    <div className="font-display text-xl font-bold text-ink">{s.total}</div>
                    <div className="text-xs text-ink-muted">Members</div>
                  </div>
                  <div className="rounded-xl bg-surface-muted p-3">
                    <div className="font-display text-xl font-bold text-ink">{s.staff}</div>
                    <div className="text-xs text-ink-muted">Staff (R4+)</div>
                  </div>
                </div>
                <div className="mt-4">
                  <RankBars counts={s.counts} />
                </div>
                {archived && (
                  <p className="mt-4 text-xs text-ink-muted">
                    Read-only category. Members become Not a member at the next role check.
                  </p>
                )}
                <footer className="mt-5 flex flex-wrap items-center gap-2 pt-1">
                  <Link to={`/members?alliance=${encodeURIComponent(a.id)}`} className="btn-outline btn-sm">
                    <Users className="h-3.5 w-3.5" />
                    View members
                  </Link>
                  {!archived && (
                    <button type="button" className="btn-ghost btn-sm" onClick={() => setArchiving(a)}>
                      <Archive className="h-3.5 w-3.5" />
                      Archive
                    </button>
                  )}
                </footer>
              </article>
            );
          })}
        </div>
      )}

      <AlliancesAddModal open={adding} onClose={() => setAdding(false)} />
      <AlliancesArchiveDialog
        alliance={archiving}
        members={archiving ? stats(archiving).total : 0}
        onClose={() => setArchiving(null)}
      />
    </div>
  );
}
