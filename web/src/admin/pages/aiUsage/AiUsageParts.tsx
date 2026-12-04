import type { ReactNode } from 'react';
import { OctagonAlert, TriangleAlert } from 'lucide-react';
import type {
  AiSpread,
  AiStatRow,
  AiTranslateStats,
  AiUsageReport,
  AiUsageTile,
  AiWritingStats,
} from '@api/admin';
import { FEATURE_LABEL, fmtUsd } from '@admin/lib/ai';
import { budgetState, deltaText, fmtCount, fmtMs, fmtShare } from './AiUsageModel';

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="font-medium text-ink">{value}</dd>
    </div>
  );
}

const METER_COLOR = {
  ok: 'var(--chart-1)',
  warned: 'var(--status-warning)',
  spent: 'var(--status-critical)',
} as const;

function BudgetMeter({ tile }: { tile: AiUsageTile }) {
  const state = budgetState(tile.spentUsd, tile.budgetUsd);
  if (!state) return <p className="mt-1 text-[13px] text-ink-muted">No budget: the feature is off.</p>;
  const width = Math.max(0, Math.min(100, state.percent));
  return (
    <div className="mt-3">
      <p className="mb-1.5 text-[13px] text-ink-muted">{`of ${fmtUsd(tile.budgetUsd ?? 0)} budget`}</p>
      <div
        role="progressbar"
        aria-label={`${FEATURE_LABEL[tile.feature]} budget used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(width)}
        className="h-2.5 w-full overflow-hidden rounded-full bg-surface-muted"
      >
        <div
          className="h-full rounded-full"
          style={{ width: `${width}%`, background: METER_COLOR[state.level] }}
        />
      </div>
      <p className="mt-1.5 flex items-center gap-1.5 text-xs text-ink-muted">
        {state.level === 'spent' && <OctagonAlert className="h-3.5 w-3.5" aria-hidden />}
        {state.level === 'warned' && <TriangleAlert className="h-3.5 w-3.5" aria-hidden />}
        {state.level === 'spent'
          ? 'Budget spent: the feature is paused until the 1st.'
          : `${Math.round(state.percent)}% of the budget used.`}
      </p>
    </div>
  );
}

/** Each feature in the current month: the spending against the budget, the requests and the month before. */
export function UsageTiles({ tiles }: { tiles: AiUsageTile[] }) {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      {tiles.map((tile) => {
        const id = `ai-tile-${tile.feature}`;
        return (
          <section key={tile.feature} className="card p-5" aria-labelledby={id}>
            <h2 id={id} className="font-display text-base font-semibold text-ink">
              {`${FEATURE_LABEL[tile.feature]} this month`}
            </h2>
            <p className="mt-2 font-display text-[28px] font-bold leading-none text-ink">
              {fmtUsd(tile.spentUsd)}
            </p>
            <BudgetMeter tile={tile} />
            <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-[13px]">
              <Fact label="Requests" value={fmtCount(tile.requests)} />
              <Fact
                label="Average cost per request"
                value={tile.avgCostUsd === null ? '—' : fmtUsd(tile.avgCostUsd)}
              />
              <Fact label="Input read from the prompt cache" value={fmtShare(tile.cacheReadShare)} />
              <Fact
                label="Last month"
                value={`${fmtUsd(tile.previous.spentUsd)} · ${deltaText(tile.spentUsd, tile.previous.spentUsd)}`}
              />
            </dl>
          </section>
        );
      })}
    </div>
  );
}

const spread = (s: AiSpread, fmt: (n: number | null) => string) =>
  `${fmt(s.avg)} · ${fmt(s.median)} · ${fmt(s.p90)}`;
const usd = (n: number | null) => (n === null ? '—' : fmtUsd(n));

/** A wide table in a region that scrolls and takes the focus, so the keyboard reaches the columns on the right. */
function Scroll({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className="mt-3 overflow-x-auto rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
    >
      {children}
    </div>
  );
}

const TH = 'px-2 py-1.5 font-medium';
const TD = 'px-2 py-1.5 text-right tabular-nums text-ink';

/** The requests that reached the model, by feature and model: average · median · 90th percentile. */
export function StatsTable({ rows }: { rows: AiStatRow[] }) {
  return (
    <section className="card p-5" aria-labelledby="ai-stats">
      <h2 id="ai-stats" className="font-display text-base font-semibold text-ink">
        By feature and model
      </h2>
      <p className="text-[13px] text-ink-muted">
        The requests that reached the model. Each cell: average · median · 90th percentile.
      </p>
      <Scroll label="By feature and model, table">
        <table className="w-full min-w-[960px] text-left text-[13px]">
          <thead>
            <tr className="text-xs text-ink-muted">
              <th scope="col" className={TH}>
                Feature and model
              </th>
              <th scope="col" className={`${TH} text-right`}>
                Requests
              </th>
              <th scope="col" className={`${TH} text-right`}>
                Spend
              </th>
              <th scope="col" className={`${TH} text-right`}>
                Cost per request
              </th>
              <th scope="col" className={`${TH} text-right`}>
                Tokens per request
              </th>
              <th scope="col" className={`${TH} text-right`}>
                Time
              </th>
              <th scope="col" className={`${TH} text-right`}>
                Refused
              </th>
              <th scope="col" className={`${TH} text-right`}>
                Fallback
              </th>
              <th scope="col" className={`${TH} text-right`}>
                Errors
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.feature}:${r.model}`} className="border-t border-line">
                <th scope="row" className="px-2 py-1.5 font-medium text-ink">
                  {FEATURE_LABEL[r.feature]} · {r.name}
                </th>
                <td className={TD}>{fmtCount(r.calls)}</td>
                <td className={TD}>{fmtUsd(r.costUsd)}</td>
                <td className={TD}>{spread(r.cost, usd)}</td>
                <td className={TD}>{spread(r.tokensPerCall, fmtCount)}</td>
                <td className={TD}>{spread(r.durationMs, fmtMs)}</td>
                <td className={TD}>{fmtShare(r.refusedShare)}</td>
                <td className={TD}>{fmtShare(r.fallbackShare)}</td>
                <td className={TD}>{fmtShare(r.errorShare)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Scroll>
    </section>
  );
}

export function TranslateCard({ stats }: { stats: AiTranslateStats }) {
  return (
    <section className="card p-5" aria-labelledby="ai-translate">
      <h2 id="ai-translate" className="font-display text-base font-semibold text-ink">
        Translations
      </h2>
      <p className="text-[13px] text-ink-muted">
        Served from the cache of the translations: {fmtShare(stats.cachedShare)} of the translations answered.
      </p>
      <Scroll label="Most asked languages, table">
        <table className="w-full text-left text-[13px]">
          <caption className="sr-only">Most asked languages</caption>
          <thead>
            <tr className="text-xs text-ink-muted">
              <th scope="col" className={TH}>
                From
              </th>
              <th scope="col" className={TH}>
                To
              </th>
              <th scope="col" className={`${TH} text-right`}>
                Translations
              </th>
            </tr>
          </thead>
          <tbody>
            {stats.pairs.map((p) => (
              <tr key={`${p.source}:${p.target}`} className="border-t border-line">
                <th scope="row" className="px-2 py-1.5 font-medium text-ink">
                  {p.source}
                </th>
                <td className="px-2 py-1.5 text-ink">{p.target}</td>
                <td className={TD}>{fmtCount(p.count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Scroll>
    </section>
  );
}

export function WritingCard({ stats }: { stats: AiWritingStats }) {
  return (
    <section className="card p-5" aria-labelledby="ai-writing">
      <h2 id="ai-writing" className="font-display text-base font-semibold text-ink">
        Writing help
      </h2>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-[13px]">
        <Fact label="Drafts" value={fmtCount(stats.drafts)} />
        <Fact label="Published" value={`${fmtCount(stats.published)} (${fmtShare(stats.publishedShare)})`} />
        <Fact
          label="Questions per draft"
          value={stats.avgQuestions === null ? '—' : stats.avgQuestions.toFixed(1)}
        />
        <Fact label="Portal and /draft" value={`${fmtCount(stats.portal)} · ${fmtCount(stats.discord)}`} />
      </dl>
    </section>
  );
}

export function PeopleTable({ people }: { people: AiUsageReport['people'] }) {
  return (
    <section className="card p-5" aria-labelledby="ai-people">
      <h2 id="ai-people" className="font-display text-base font-semibold text-ink">
        Who uses the AI most
      </h2>
      {people.length === 0 ? (
        <p className="mt-2 text-[13px] text-ink-muted">Nobody in this period.</p>
      ) : (
        <Scroll label="Who uses the AI most, table">
          <table className="w-full text-left text-[13px]">
            <thead>
              <tr className="text-xs text-ink-muted">
                <th scope="col" className={TH}>
                  Person
                </th>
                <th scope="col" className={`${TH} text-right`}>
                  Requests
                </th>
                <th scope="col" className={`${TH} text-right`}>
                  Spend
                </th>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.person.id} className="border-t border-line">
                  <th scope="row" className="px-2 py-1.5 font-medium text-ink">
                    {p.person.name}
                  </th>
                  <td className={TD}>{fmtCount(p.requests)}</td>
                  <td className={TD}>{fmtUsd(p.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      )}
    </section>
  );
}
