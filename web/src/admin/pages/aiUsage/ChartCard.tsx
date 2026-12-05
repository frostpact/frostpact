import { useId, useState, type ReactNode } from 'react';
import { Table2 } from 'lucide-react';

export interface LegendItem {
  label: string;
  color: string;
}

/** The names of the series with a swatch of their colour: the text in the ink tokens, the colour on the swatch only. */
export function ChartLegend({ items }: { items: readonly LegendItem[] }) {
  return (
    <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: i.color }} />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

export interface DataColumn<T> {
  header: string;
  value: (row: T) => string;
  numeric?: boolean;
}

/** The numbers of a chart as a table; the first column heads each row. */
export function ChartData<T>({
  caption,
  rows,
  columns,
  rowKey,
}: {
  caption: string;
  rows: readonly T[];
  columns: readonly DataColumn<T>[];
  rowKey: (row: T) => string;
}) {
  return (
    <table className="w-full text-left text-[13px]">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr className="text-xs text-ink-muted">
          {columns.map((c) => (
            <th
              key={c.header}
              scope="col"
              className={c.numeric ? 'px-2 py-1.5 text-right font-medium' : 'px-2 py-1.5 font-medium'}
            >
              {c.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={rowKey(row)} className="border-t border-line">
            {columns.map((c, i) =>
              i === 0 ? (
                <th key={c.header} scope="row" className="px-2 py-1.5 font-medium text-ink">
                  {c.value(row)}
                </th>
              ) : (
                <td
                  key={c.header}
                  className={
                    c.numeric ? 'px-2 py-1.5 text-right tabular-nums text-ink' : 'px-2 py-1.5 text-ink'
                  }
                >
                  {c.value(row)}
                </td>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export interface TipRow {
  name?: unknown;
  value?: unknown;
  color?: string;
  dataKey?: unknown;
}

/** The tooltip of a bar: the value first, in bold, then the series with a short line of its colour. */
export function ChartTooltip({
  active,
  payload,
  label,
  format,
}: {
  active?: boolean;
  payload?: readonly TipRow[];
  label?: unknown;
  format: (n: number) => string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="card px-3 py-2 text-xs shadow-pop">
      <p className="mb-1 text-ink-muted">{String(label ?? '')}</p>
      <ul className="space-y-0.5">
        {payload.map((row) => (
          <li key={String(row.dataKey)} className="flex items-center gap-2">
            <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: row.color }} />
            <strong className="font-semibold tabular-nums text-ink">{format(Number(row.value ?? 0))}</strong>
            <span className="text-ink-muted">{String(row.name ?? '')}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A chart in a card: the title, the legend, the chart (its box includes the axis), and its numbers as a table behind
 * Show data, for whoever cannot read the chart.
 */
export function ChartCard({
  title,
  subtitle,
  legend,
  data,
  height = 256,
  children,
}: {
  title: string;
  subtitle?: string;
  legend?: ReactNode;
  data: ReactNode;
  /** The height of the chart in pixels. */
  height?: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className="card p-5" aria-labelledby={`${id}-title`}>
      <header className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={`${id}-title`} className="font-display text-base font-semibold text-ink">
            {title}
          </h2>
          {subtitle && <p className="text-[13px] text-ink-muted">{subtitle}</p>}
        </div>
        <button
          type="button"
          className="btn-ghost btn-sm"
          aria-expanded={open}
          aria-controls={`${id}-data`}
          onClick={() => setOpen((o) => !o)}
        >
          <Table2 className="h-3.5 w-3.5" aria-hidden />
          {open ? 'Hide data' : 'Show data'}
          <span className="sr-only"> of {title}</span>
        </button>
      </header>
      {legend}
      <div style={{ height }}>{children}</div>
      <div
        id={`${id}-data`}
        hidden={!open}
        role="region"
        aria-label={`Data of ${title}`}
        tabIndex={0}
        className="mt-4 max-h-80 overflow-auto rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
      >
        {data}
      </div>
    </section>
  );
}
