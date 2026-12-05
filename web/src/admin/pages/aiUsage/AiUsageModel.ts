import type { AiFeature, AiUsageQuery, AiUsageReport } from '@api/admin';

export type RangeKey = '30' | '90' | '365';
export const RANGES: { key: RangeKey; label: string }[] = [
  { key: '30', label: '30 days' },
  { key: '90', label: '90 days' },
  { key: '365', label: '365 days' },
];

/** The colour of each feature in the charts: the same in every chart and with any filter. */
export const FEATURE_COLOR: Record<AiFeature, string> = {
  translate: 'var(--chart-1)',
  writing: 'var(--chart-2)',
};
/** The four groups of the outcomes, in the order of the stack. */
export const OUTCOME_SERIES = [
  { key: 'answered', label: 'Answered', color: 'var(--chart-1)' },
  { key: 'fallback', label: 'Answered by a fallback model', color: 'var(--chart-2)' },
  { key: 'limited', label: 'Stopped by the budget or the hourly limit', color: 'var(--chart-3)' },
  { key: 'failed', label: 'Refused, cut, invalid or failed', color: 'var(--chart-4)' },
] as const;

const DAY_MS = 86_400_000;
const dayOf = (at: Date) => at.toISOString().slice(0, 10);

/** The days of a range that ends today (UTC), and the feature. */
export function usageQuery(range: RangeKey, feature: 'all' | AiFeature, now: Date): AiUsageQuery {
  const to = dayOf(now);
  const from = dayOf(new Date(Date.parse(`${to}T00:00:00Z`) - (Number(range) - 1) * DAY_MS));
  return feature === 'all' ? { from, to } : { from, to, feature };
}

/** A tick of the dollar axis: the real value, with the decimals it needs (never the "<$0.0001" of the summaries). */
export function fmtUsdTick(n: number): string {
  if (n === 0) return '$0';
  if (n >= 1) return `$${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const decimals = Math.min(10, Math.max(2, Math.ceil(-Math.log10(n)) + 2));
  return `$${n.toFixed(decimals).replace(/(\.\d{2}\d*?)0+$/, '$1')}`;
}

/** The height in pixels of the chart of the models: a row for each, never a mostly empty card. */
export function modelChartHeight(count: number): number {
  return Math.min(320, Math.max(96, count * 44 + 24));
}

/** The room, in pixels, the value at the tip of the longest bar needs to its right (14 px text). */
export function labelRoom(labels: string[]): number {
  return Math.ceil(Math.max(0, ...labels.map((l) => l.length)) * 8.5) + 16;
}

export const fmtShare = (share: number | null) => (share === null ? '—' : `${Math.round(share * 100)}%`);
export const fmtCount = (n: number | null) => (n === null ? '—' : Math.round(n).toLocaleString('en-GB'));
export function fmtMs(ms: number | null): string {
  if (ms === null) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

/** The spending against the budget: from 80% a warning, from 100% the feature is paused. */
export function budgetState(
  spentUsd: number,
  budgetUsd: number | null,
): { percent: number; level: 'ok' | 'warned' | 'spent' } | null {
  if (budgetUsd === null || budgetUsd <= 0) return null;
  const percent = (spentUsd / budgetUsd) * 100;
  return { percent, level: percent >= 100 ? 'spent' : percent >= 80 ? 'warned' : 'ok' };
}

export function deltaText(current: number, previous: number): string {
  if (previous === 0) return 'Nothing spent last month';
  const delta = Math.round(((current - previous) / previous) * 100);
  return delta === 0 ? 'Same as last month' : `${delta > 0 ? '+' : ''}${delta}% vs last month`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Nov 20" for a day of the axis. */
export function axisDay(start: string): string {
  const [, month = '1', day = '1'] = start.split('-');
  return `${MONTHS[Number(month) - 1] ?? ''} ${Number(day)}`;
}
/** A bar in a table or a tooltip: "Nov 20", or "Week of Nov 16". */
export const bucketLabel = (start: string, bucket: 'day' | 'week') =>
  bucket === 'week' ? `Week of ${axisDay(start)}` : axisDay(start);

export const hasRequests = (r: AiUsageReport) =>
  r.outcomes.some((p) => p.answered + p.fallback + p.limited + p.failed > 0);

/** The features of the spending chart: the one of the filter, else those with a tile or some spending. */
export function seriesFeatures(r: AiUsageReport): AiFeature[] {
  if (r.feature !== null) return [r.feature];
  return (['translate', 'writing'] as const).filter(
    (f) => r.tiles.some((t) => t.feature === f) || r.spend.some((p) => p[f] > 0),
  );
}
