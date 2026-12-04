/**
 * AI usage (/ai-usage, Admins only): the spending of each AI feature in the month against its budget, the charts of a
 * period with their data, the statistics by feature and model, the people who use the AI most and the CSV of the calls.
 * Times in UTC.
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChartColumn, Download, Settings } from 'lucide-react';
import clsx from 'clsx';
import type { AiFeature, AiUsageReport } from '@api/admin';
import { aiUsageExportPath, useAiUsage } from '@admin/api/queries';
import { PageError } from '@admin/layout/PageState';
import { FEATURE_LABEL } from '@admin/lib/ai';
import { EmptyState, PageHeader, Select, Skeleton, Tabs } from '@shared/ui';
import { ModelChart, OutcomeChart, SpendChart } from './AiCharts';
import { hasRequests, RANGES, seriesFeatures, usageQuery, type RangeKey } from './AiUsageModel';
import { PeopleTable, StatsTable, TranslateCard, UsageTiles, WritingCard } from './AiUsageParts';

export default function AiUsagePage() {
  const [range, setRange] = useState<RangeKey>('30');
  const [feature, setFeature] = useState<'all' | AiFeature>('all');
  const query = useMemo(() => usageQuery(range, feature, new Date()), [range, feature]);
  const usage = useAiUsage(query);
  const features = usage.data?.tiles.map((t) => t.feature) ?? [];
  return (
    <div>
      <PageHeader
        title="AI usage"
        subtitle="What the AI features cost, how the requests end and who makes them. Times in UTC."
        actions={
          <>
            <Link to="/settings/ai" className="btn-ghost">
              <Settings className="h-4 w-4" aria-hidden />
              AI settings
            </Link>
            <a href={aiUsageExportPath(query)} download className="btn-outline">
              <Download className="h-4 w-4" aria-hidden />
              Download CSV
            </a>
          </>
        }
      />
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <Tabs items={RANGES} value={range} onChange={(key) => setRange(key as RangeKey)} />
        <Select
          label="Feature"
          className="w-52"
          value={feature}
          onChange={(e) => setFeature(e.target.value as 'all' | AiFeature)}
          options={[
            { value: 'all', label: 'All features' },
            ...features.map((f) => ({ value: f, label: FEATURE_LABEL[f] })),
          ]}
        />
      </div>
      {usage.isPending ? (
        <div className="space-y-4" aria-busy="true">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-72 w-full" />
        </div>
      ) : usage.isError ? (
        <PageError error={usage.error} retry={() => void usage.refetch()} />
      ) : (
        <AiUsageView report={usage.data} stale={usage.isPlaceholderData} />
      )}
    </div>
  );
}

/** The report; while another period loads, the previous one stays, dimmed. */
export function AiUsageView({ report, stale }: { report: AiUsageReport; stale: boolean }) {
  return (
    <div className={clsx('space-y-5 transition-opacity', stale && 'opacity-60')} aria-busy={stale}>
      <UsageTiles tiles={report.tiles} />
      {!hasRequests(report) ? (
        <div className="card">
          <EmptyState
            icon={ChartColumn}
            title="No AI requests in this period."
            text="Choose a longer period, or come back after the first requests."
          />
        </div>
      ) : (
        <>
          <div className="grid gap-5 xl:grid-cols-2">
            <SpendChart points={report.spend} bucket={report.bucket} features={seriesFeatures(report)} />
            <OutcomeChart points={report.outcomes} bucket={report.bucket} />
          </div>
          <ModelChart models={report.models} />
          <StatsTable rows={report.stats} />
          {(report.translate || report.writing) && (
            <div className="grid gap-5 xl:grid-cols-2">
              {report.translate && <TranslateCard stats={report.translate} />}
              {report.writing && <WritingCard stats={report.writing} />}
            </div>
          )}
          <PeopleTable people={report.people} />
        </>
      )}
    </div>
  );
}
