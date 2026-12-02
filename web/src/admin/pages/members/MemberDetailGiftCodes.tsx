/** Gift codes tab of the member page: the results of the member's accounts, grouped by code (newest first). */
import { ArrowRight, Gift, Info } from 'lucide-react';
import type { MemberDetail, PlayerAccount, RedemptionStatus } from '@api/admin';
import { StatusPill } from '@admin/domain';
import { RouteLink } from '@admin/layout/RouteLink';
import { to } from '@admin/routes';
import { fmtDateTime, fmtRelative } from '@shared/lib/format';
import { Badge, EmptyState } from '@shared/ui';

const ORDER: RedemptionStatus[] = ['success', 'already_claimed', 'pending', 'failed', 'skipped'];
type Result = NonNullable<MemberDetail['giftCodes']>[number];

export default function MemberDetailGiftCodes({
  approved,
  results,
  accounts,
}: {
  approved: boolean;
  results: Result[];
  accounts: PlayerAccount[];
}) {
  const order = new Map(accounts.map((a, i) => [a.fid, i]));
  const groups = new Map<string, Result[]>();
  for (const r of results) groups.set(r.code, [...(groups.get(r.code) ?? []), r]);
  const newest = (code: string) =>
    (groups.get(code) ?? []).reduce((at, r) => (r.updatedAt > at ? r.updatedAt : at), '');
  const codes = [...groups.keys()].sort((a, b) => newest(b).localeCompare(newest(a)));
  const totals = ORDER.map((s) => ({ s, n: results.filter((r) => r.status === s).length })).filter(
    (t) => t.n > 0,
  );

  if (codes.length === 0) {
    return (
      <div className="card">
        <EmptyState
          icon={Gift}
          title="No gift codes yet."
          text={
            approved
              ? 'Every new code is redeemed on the accounts with gift codes on.'
              : 'Gift codes are redeemed only for approved members.'
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-ink">
          {codes.length} code{codes.length === 1 ? '' : 's'}
        </span>
        <span className="text-ink-faint" aria-hidden>
          ·
        </span>
        {totals.map((t) => (
          <span key={t.s} className="inline-flex items-center gap-1">
            <StatusPill kind="redemption" value={t.s} />
            <span className="text-xs tabular-nums text-ink-muted">{t.n}</span>
          </span>
        ))}
      </div>

      <div className="grid gap-3 xl:grid-cols-2">
        {codes.map((code) => {
          const rows = [...(groups.get(code) ?? [])].sort(
            (a, b) => (order.get(a.fid) ?? 0) - (order.get(b.fid) ?? 0),
          );
          return (
            <section key={code} className="card p-4">
              <header className="flex flex-wrap items-center justify-between gap-2">
                <RouteLink
                  to={to('/gift-codes/:code', { code })}
                  className="font-mono text-[15px] font-bold tracking-wide text-primary hover:underline"
                >
                  {code}
                </RouteLink>
                <RouteLink
                  to={to('/gift-codes/:code', { code })}
                  className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted hover:text-primary"
                >
                  {`Updated ${fmtRelative(newest(code))}`}
                  <ArrowRight className="h-3 w-3" />
                </RouteLink>
              </header>
              <ul className="mt-3 divide-y divide-line border-t border-line">
                {rows.map((r) => {
                  const acc = accounts.find((a) => a.fid === r.fid);
                  return (
                    <li
                      key={r.fid}
                      className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2.5 last:pb-0"
                    >
                      <span className="min-w-0">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-ink">
                            {acc?.nickname ?? r.fid}
                          </span>
                          <Badge tone={acc?.kind === 'farm' ? 'neutral' : 'primary'}>
                            {acc?.kind === 'farm' ? 'Farm' : 'Main'}
                          </Badge>
                        </span>
                        <span className="mt-0.5 block text-xs text-ink-muted">
                          <span className="font-mono">{r.fid}</span> ·{' '}
                          <span title={fmtDateTime(r.updatedAt)}>{fmtRelative(r.updatedAt)}</span>
                        </span>
                      </span>
                      <StatusPill kind="redemption" value={r.status} />
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
      <p className="flex items-start gap-2 text-xs text-ink-muted">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        Accounts with gift codes off are not redeemed. Only the player can turn gift codes on or off.
      </p>
    </div>
  );
}
