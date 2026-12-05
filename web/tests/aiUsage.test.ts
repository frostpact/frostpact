import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AiStatRow, AiUsageTile } from '@api/admin';
import { ChartData } from '@admin/pages/aiUsage/ChartCard';
import { StatsTable, UsageTiles } from '@admin/pages/aiUsage/AiUsageParts';
import {
  axisDay,
  bucketLabel,
  budgetState,
  deltaText,
  fmtMs,
  fmtUsdTick,
  labelRoom,
  modelChartHeight,
  fmtShare,
  usageQuery,
} from '@admin/pages/aiUsage/AiUsageModel';

const NOW = new Date('2026-11-24T15:00:00Z');
const tile: AiUsageTile = {
  feature: 'translate',
  month: '2026-11',
  spentUsd: 0.42,
  budgetUsd: 20,
  requests: 12,
  answered: 7,
  avgCostUsd: 0.00075,
  cacheReadShare: 0.25,
  previous: { spentUsd: 0.21, requests: 3 },
};

describe('the model of AI usage', () => {
  it('asks for the days of a range ending today (UTC), and a feature', () => {
    expect(usageQuery('30', 'all', NOW)).toEqual({ from: '2026-10-26', to: '2026-11-24' });
    expect(usageQuery('365', 'translate', NOW)).toEqual({
      from: '2025-11-25',
      to: '2026-11-24',
      feature: 'translate',
    });
  });

  it('measures the budget with a level, and compares the month with the one before', () => {
    expect(budgetState(0.42, 20)).toEqual({ percent: expect.closeTo(2.1, 10), level: 'ok' });
    expect(budgetState(16, 20)?.level).toBe('warned');
    expect(budgetState(20, 20)?.level).toBe('spent');
    expect(budgetState(1, null)).toBeNull();
    expect([deltaText(0.5, 0.25), deltaText(0.75, 1), deltaText(1, 1), deltaText(0.2, 0)]).toEqual([
      '+100% vs last month',
      '-25% vs last month',
      'Same as last month',
      'Nothing spent last month',
    ]);
  });

  it('writes days, weeks, shares and times as the panel shows them', () => {
    expect([
      bucketLabel('2026-11-20', 'day'),
      bucketLabel('2026-11-16', 'week'),
      axisDay('2026-11-20'),
    ]).toEqual(['Nov 20', 'Week of Nov 16', 'Nov 20']);
    expect([fmtShare(0.25), fmtShare(null), fmtMs(350), fmtMs(15500), fmtMs(null)]).toEqual([
      '25%',
      '—',
      '350 ms',
      '15.5 s',
      '—',
    ]);
  });
});

describe('the parts of AI usage', () => {
  it('shows the month of a feature against its budget, with the level in words', () => {
    const html = renderToStaticMarkup(
      createElement(UsageTiles, { tiles: [tile, { ...tile, feature: 'writing', budgetUsd: null }] }),
    );
    expect(html).toContain('Translation this month');
    expect(html).toContain('$0.42');
    expect(html).toContain('of $20.00 budget');
    expect(html).toContain('aria-valuenow="2"');
    expect(html).toContain('2% of the budget used.');
    expect(html).toContain('+100% vs last month');
    expect(html).toContain('No budget: the feature is off.');
  });

  it('gives every chart its numbers as a table with a caption and row headers', () => {
    const html = renderToStaticMarkup(
      createElement(ChartData<{ start: string; usd: string }>, {
        caption: 'Spend per day',
        rows: [{ start: 'Nov 20', usd: '$0.0053' }],
        rowKey: (r) => r.start,
        columns: [
          { header: 'Day', value: (r) => r.start },
          { header: 'Translation', value: (r) => r.usd, numeric: true },
        ],
      }),
    );
    expect(html).toContain('<caption class="sr-only">Spend per day</caption>');
    expect(html).toContain('<th scope="row" class="px-2 py-1.5 font-medium text-ink">Nov 20</th>');
    expect(html).toContain('$0.0053</td>');
  });

  it('shows average, median and 90th percentile of each feature and model', () => {
    const row: AiStatRow = {
      feature: 'translate',
      model: 'claude-haiku-5-5',
      name: 'Claude Haiku 5.5',
      calls: 6,
      answered: 5,
      costUsd: 0.002,
      tokens: 5700,
      cost: { avg: 0.0004, median: 0.0003, p90: 0.00076 },
      tokensPerCall: { avg: 1140, median: 1000, p90: 1740 },
      durationMs: { avg: 5333.3, median: 350, p90: 15500 },
      refusedShare: 0,
      fallbackShare: 0,
      errorShare: 1 / 6,
    };
    const html = renderToStaticMarkup(createElement(StatsTable, { rows: [row] }));
    expect(html).toContain('Claude Haiku 5.5');
    expect(html).toContain('$0.0004 · $0.0003 · $0.00076');
    expect(html).toContain('1,140 · 1,000 · 1,740');
    expect(html).toContain('5.3 s · 350 ms · 15.5 s');
    expect(html).toContain('17%');
  });
});

describe('the axis and the chart of the models', () => {
  it('writes the real value of a dollar tick', () => {
    expect(fmtUsdTick(0)).toBe('$0');
    expect(fmtUsdTick(0.00009)).toBe('$0.00009');
    expect(fmtUsdTick(0.00018)).toBe('$0.00018');
    expect(fmtUsdTick(0.000045)).toBe('$0.000045');
    expect(fmtUsdTick(0.05)).toBe('$0.05');
    expect(fmtUsdTick(0.5)).toBe('$0.50');
    expect(fmtUsdTick(12)).toBe('$12.00');
  });
  it('gives the chart of the models a row for each, within limits', () => {
    expect(modelChartHeight(1)).toBe(96);
    expect(modelChartHeight(3)).toBe(156);
    expect(modelChartHeight(50)).toBe(320);
  });
  it('leaves room for the longest value at the tip of a bar', () => {
    expect(labelRoom(['$0.00036'])).toBeGreaterThanOrEqual(8 * 8 + 16);
    expect(labelRoom(['$1', '$1,234.56'])).toBeGreaterThan(labelRoom(['$1']));
    expect(labelRoom([])).toBe(16);
  });
});
