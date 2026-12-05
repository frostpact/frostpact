import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { AiFeature, AiModelSpend, AiOutcomePoint, AiSpendPoint } from '@api/admin';
import { FEATURE_LABEL, fmtUsd } from '@admin/lib/ai';
import {
  axisDay,
  bucketLabel,
  FEATURE_COLOR,
  fmtCount,
  fmtUsdTick,
  labelRoom,
  modelChartHeight,
  OUTCOME_SERIES,
} from './AiUsageModel';
import { ChartCard, ChartData, ChartLegend, ChartTooltip } from './ChartCard';

const TICK = { fill: 'rgb(var(--ink-muted))', fontSize: 12 };
const GRID = 'rgb(var(--line))';
const BASELINE = { stroke: 'rgb(var(--line-strong))' };
const CURSOR = { fill: 'rgb(var(--muted))' };
/** 2 px of the surface between touching segments: the gap, not a border. */
const GAP = { stroke: 'rgb(var(--surface))', strokeWidth: 2 };
const DESC = 'The same numbers are in the table under Show data.';

export function SpendChart({
  points,
  bucket,
  features,
}: {
  points: AiSpendPoint[];
  bucket: 'day' | 'week';
  features: AiFeature[];
}) {
  const title = bucket === 'week' ? 'Spend per week' : 'Spend per day';
  return (
    <ChartCard
      title={title}
      subtitle="US dollars, by feature."
      legend={
        <ChartLegend items={features.map((f) => ({ label: FEATURE_LABEL[f], color: FEATURE_COLOR[f] }))} />
      }
      data={
        <ChartData
          caption={title}
          rows={points}
          rowKey={(p) => p.start}
          columns={[
            { header: bucket === 'week' ? 'Week' : 'Day', value: (p) => bucketLabel(p.start, bucket) },
            ...features.map((f) => ({
              header: FEATURE_LABEL[f],
              value: (p: AiSpendPoint) => fmtUsd(p[f]),
              numeric: true,
            })),
          ]}
        />
      }
    >
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} title={title} desc={DESC}>
          <CartesianGrid vertical={false} stroke={GRID} />
          <XAxis
            dataKey="start"
            tickFormatter={axisDay}
            tickLine={false}
            axisLine={BASELINE}
            tick={TICK}
            minTickGap={16}
          />
          <YAxis tickFormatter={fmtUsdTick} width={64} tickLine={false} axisLine={false} tick={TICK} />
          <Tooltip
            cursor={CURSOR}
            content={(p) => (
              <ChartTooltip
                active={p.active}
                payload={p.payload}
                label={bucketLabel(String(p.label ?? ''), bucket)}
                format={fmtUsd}
              />
            )}
          />
          {features.map((f, i) => (
            <Bar
              key={f}
              dataKey={f}
              name={FEATURE_LABEL[f]}
              stackId="spend"
              fill={FEATURE_COLOR[f]}
              {...GAP}
              maxBarSize={24}
              radius={i === features.length - 1 ? [4, 4, 0, 0] : 0}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

export function OutcomeChart({ points, bucket }: { points: AiOutcomePoint[]; bucket: 'day' | 'week' }) {
  const title = bucket === 'week' ? 'Requests per week' : 'Requests per day';
  return (
    <ChartCard
      title={title}
      subtitle="Every request, by how it ended."
      legend={<ChartLegend items={OUTCOME_SERIES} />}
      data={
        <ChartData
          caption={title}
          rows={points}
          rowKey={(p) => p.start}
          columns={[
            { header: bucket === 'week' ? 'Week' : 'Day', value: (p) => bucketLabel(p.start, bucket) },
            ...OUTCOME_SERIES.map((s) => ({
              header: s.label,
              value: (p: AiOutcomePoint) => fmtCount(p[s.key]),
              numeric: true,
            })),
          ]}
        />
      }
    >
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} title={title} desc={DESC}>
          <CartesianGrid vertical={false} stroke={GRID} />
          <XAxis
            dataKey="start"
            tickFormatter={axisDay}
            tickLine={false}
            axisLine={BASELINE}
            tick={TICK}
            minTickGap={16}
          />
          <YAxis allowDecimals={false} width={40} tickLine={false} axisLine={false} tick={TICK} />
          <Tooltip
            cursor={CURSOR}
            content={(p) => (
              <ChartTooltip
                active={p.active}
                payload={p.payload}
                label={bucketLabel(String(p.label ?? ''), bucket)}
                format={(n) => fmtCount(n)}
              />
            )}
          />
          {OUTCOME_SERIES.map((s, i) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              stackId="outcomes"
              fill={s.color}
              {...GAP}
              maxBarSize={24}
              radius={i === OUTCOME_SERIES.length - 1 ? [4, 4, 0, 0] : 0}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

/** One series: one colour, no legend (the title names it), the value at the tip of each bar. */
export function ModelChart({ models }: { models: AiModelSpend[] }) {
  const title = 'Spend by model';
  return (
    <ChartCard
      title={title}
      height={modelChartHeight(models.length)}
      subtitle="US dollars in the period, by the model the settings asked for."
      data={
        <ChartData
          caption={title}
          rows={models}
          rowKey={(m) => m.model}
          columns={[
            { header: 'Model', value: (m) => m.name },
            { header: 'Spend', value: (m) => fmtUsd(m.costUsd), numeric: true },
            { header: 'Requests answered', value: (m) => fmtCount(m.calls), numeric: true },
          ]}
        />
      }
    >
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={models}
          layout="vertical"
          margin={{ top: 0, right: labelRoom(models.map((m) => fmtUsd(m.costUsd))), bottom: 0, left: 0 }}
          title={title}
          desc={DESC}
        >
          <XAxis type="number" hide />
          <YAxis type="category" dataKey="name" width={136} tickLine={false} axisLine={false} tick={TICK} />
          <Tooltip
            cursor={CURSOR}
            content={(p) => (
              <ChartTooltip active={p.active} payload={p.payload} label={p.label} format={fmtUsd} />
            )}
          />
          <Bar
            dataKey="costUsd"
            name="Spend"
            fill="var(--chart-1)"
            maxBarSize={24}
            radius={[0, 4, 4, 0]}
            isAnimationActive={false}
          >
            <LabelList
              dataKey="costUsd"
              position="right"
              formatter={(v: unknown) => fmtUsd(Number(v))}
              fill="rgb(var(--ink))"
            />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}
