import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Inbox } from 'lucide-react';
import { Pagination } from './Pagination';
import { SearchInput } from './SearchInput';

export interface Column<T> {
  key: string;
  header: string;
  render?: (r: T) => ReactNode;
  sortValue?: (r: T) => string | number;
  width?: string;
  align?: 'left' | 'right' | 'center';
  hideBelow?: 'md' | 'lg';
}

export interface DataTableProps<T> {
  rows: T[];
  columns: Column<T>[];
  rowKey: (r: T) => string;
  searchable?: boolean;
  searchText?: (r: T) => string;
  pageSize?: number;
  selectable?: boolean;
  selected?: Set<string>;
  onSelect?: (ids: Set<string>) => void;
  onRowClick?: (r: T) => void;
  empty?: ReactNode;
  toolbar?: ReactNode;
  initialSort?: { key: string; dir: 'asc' | 'desc' };
  loading?: boolean;
}

type SortState = { key: string; dir: 'asc' | 'desc' } | null;

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const ALIGN = { left: 'text-left', right: 'text-right', center: 'text-center' } as const;
const HIDE = { md: 'hidden md:table-cell', lg: 'hidden lg:table-cell' } as const;
const CHECK =
  'h-4 w-4 cursor-pointer rounded border-line-strong accent-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60';

function DefaultEmpty() {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-muted text-ink-faint">
        <Inbox className="h-6 w-6" />
      </div>
      <div className="font-display text-base font-semibold text-ink">No results</div>
      <div className="mt-1 text-[13px] text-ink-muted">Try changing your search or filters</div>
    </div>
  );
}

export function DataTable<T>({
  rows,
  columns,
  rowKey,
  searchable,
  searchText,
  pageSize = 20,
  selectable,
  selected,
  onSelect,
  onRowClick,
  empty,
  toolbar,
  initialSort,
  loading,
}: DataTableProps<T>) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState>(initialSort ?? null);
  const [page, setPage] = useState(1);
  const [innerSel, setInnerSel] = useState<Set<string>>(new Set());
  const sel = selected ?? innerSel;
  const setSel = (s: Set<string>) => {
    if (!selected) setInnerSel(s);
    onSelect?.(s);
  };

  const filtered = useMemo(() => {
    const q = norm(query.trim());
    if (!searchable || !q) return rows;
    const text =
      searchText ??
      ((r: T) =>
        Object.values(r as Record<string, unknown>)
          .filter((v) => typeof v === 'string' || typeof v === 'number')
          .join(' '));
    return rows.filter((r) => norm(text(r)).includes(q));
  }, [rows, query, searchable, searchText]);

  const sorted = useMemo(() => {
    if (!sort) return filtered;
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sortValue) return filtered;
    const get = col.sortValue;
    const m = sort.dir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const va = get(a),
        vb = get(b);
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * m;
      return collator.compare(String(va), String(vb)) * m;
    });
  }, [filtered, sort, columns]);

  const total = sorted.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  useEffect(() => {
    setPage(1);
  }, [query, sort, rows.length, pageSize]);
  const cur = Math.min(page, pages);
  const from = total === 0 ? 0 : (cur - 1) * pageSize + 1;
  const to = Math.min(total, cur * pageSize);
  const pageRows = useMemo(() => sorted.slice((cur - 1) * pageSize, cur * pageSize), [sorted, cur, pageSize]);

  const pageIds = pageRows.map(rowKey);
  const nSelOnPage = pageIds.filter((id) => sel.has(id)).length;
  const allOnPage = pageIds.length > 0 && nSelOnPage === pageIds.length;
  const masterRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (masterRef.current) masterRef.current.indeterminate = nSelOnPage > 0 && !allOnPage;
  });

  const toggleAll = () => {
    const next = new Set(sel);
    if (allOnPage) pageIds.forEach((id) => next.delete(id));
    else pageIds.forEach((id) => next.add(id));
    setSel(next);
  };
  const toggleOne = (id: string) => {
    const next = new Set(sel);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSel(next);
  };
  const cycleSort = (key: string) => {
    setSort((s) =>
      !s || s.key !== key ? { key, dir: 'asc' } : s.dir === 'asc' ? { key, dir: 'desc' } : null,
    );
  };

  const showToolbar = searchable || toolbar || (selectable && sel.size > 0);
  const colCount = columns.length + (selectable ? 1 : 0);
  const isEmpty = !loading && total === 0;
  const base = 'px-4 align-middle';

  return (
    <div className="flex flex-col gap-3">
      {showToolbar && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            {searchable && <SearchInput value={query} onChange={setQuery} placeholder="Search…" />}
            {selectable && sel.size > 0 && (
              <div className="flex items-center gap-2 text-[13px]">
                <span className="font-medium text-ink">{sel.size} selected</span>
                <button
                  type="button"
                  onClick={() => setSel(new Set())}
                  className="rounded-lg px-2 py-1 font-medium text-ink-muted transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
                >
                  Clear selection
                </button>
              </div>
            )}
          </div>
          {toolbar && <div className="flex flex-wrap items-center gap-2">{toolbar}</div>}
        </div>
      )}

      <div className="card hidden overflow-x-auto md:block">
        <table className="w-full border-collapse text-sm">
          <thead className="relative z-10">
            <tr className="h-11 border-b border-line bg-surface-muted/70 backdrop-blur">
              {selectable && (
                <th className="w-12 px-4 align-middle">
                  <input
                    ref={masterRef}
                    type="checkbox"
                    className={CHECK}
                    checked={allOnPage}
                    onChange={toggleAll}
                    disabled={loading || pageIds.length === 0}
                    aria-label="Select all"
                  />
                </th>
              )}
              {columns.map((c) => {
                const sortable = !!c.sortValue;
                const active = sort?.key === c.key;
                const Icon = !active ? ArrowUpDown : sort!.dir === 'asc' ? ArrowUp : ArrowDown;
                const label = <span className="truncate">{c.header}</span>;
                return (
                  <th
                    key={c.key}
                    style={c.width ? { width: c.width } : undefined}
                    scope="col"
                    aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                    className={`${base} text-xs font-medium uppercase tracking-wide text-ink-muted whitespace-nowrap ${ALIGN[c.align ?? 'left']} ${c.hideBelow ? HIDE[c.hideBelow] : ''}`}
                  >
                    {sortable ? (
                      <button
                        type="button"
                        onClick={() => cycleSort(c.key)}
                        className={`group -mx-2 inline-flex items-center gap-1.5 rounded-lg px-2 py-1 uppercase tracking-wide transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${active ? 'text-ink' : ''} ${c.align === 'right' ? 'flex-row-reverse' : ''}`}
                      >
                        {label}
                        <Icon
                          className={`h-3.5 w-3.5 shrink-0 transition-opacity ${active ? 'opacity-100' : 'opacity-40 group-hover:opacity-80'}`}
                        />
                      </button>
                    ) : (
                      label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {loading &&
              Array.from({ length: Math.min(pageSize, 6) }).map((_, i) => (
                <tr key={`sk${i}`} className="h-14 border-b border-line last:border-0">
                  {selectable && (
                    <td className="px-4">
                      <div className="h-4 w-4 animate-pulse rounded bg-surface-muted" />
                    </td>
                  )}
                  {columns.map((c, j) => (
                    <td key={c.key} className={`${base} ${c.hideBelow ? HIDE[c.hideBelow] : ''}`}>
                      <div
                        className={`h-3.5 animate-pulse rounded-md bg-surface-muted ${c.align === 'right' ? 'ml-auto' : c.align === 'center' ? 'mx-auto' : ''}`}
                        style={{
                          width: `${[70, 55, 80, 45, 60][(i + j) % 5]}%`,
                          animationDelay: `${(i * 80) % 400}ms`,
                        }}
                      />
                    </td>
                  ))}
                </tr>
              ))}

            {!loading &&
              pageRows.map((r) => {
                const id = rowKey(r);
                const isSel = sel.has(id);
                return (
                  <tr
                    key={id}
                    onClick={
                      onRowClick
                        ? (e) => {
                            if ((e.target as HTMLElement).closest('button,a,input,label')) return;
                            onRowClick(r);
                          }
                        : undefined
                    }
                    className={`h-14 border-b border-line transition-colors last:border-0 hover:bg-surface-muted/60 ${isSel ? 'bg-accent-50/50' : ''} ${onRowClick ? 'cursor-pointer' : ''}`}
                  >
                    {selectable && (
                      <td className="w-12 px-4 align-middle">
                        <input
                          type="checkbox"
                          className={CHECK}
                          checked={isSel}
                          onChange={() => toggleOne(id)}
                          aria-label="Select row"
                        />
                      </td>
                    )}
                    {columns.map((c) => (
                      <td
                        key={c.key}
                        className={`${base} text-[14px] text-ink ${ALIGN[c.align ?? 'left']} ${c.hideBelow ? HIDE[c.hideBelow] : ''}`}
                      >
                        {c.render ? c.render(r) : String((r as Record<string, unknown>)[c.key] ?? '')}
                      </td>
                    ))}
                  </tr>
                );
              })}

            {isEmpty && (
              <tr>
                <td colSpan={colCount}>{empty ?? <DefaultEmpty />}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Mobile: one card per row (below md) */}
      <div className="flex flex-col gap-2 md:hidden">
        {loading &&
          Array.from({ length: Math.min(pageSize, 4) }).map((_, i) => (
            <div key={`mk${i}`} className="card h-24 animate-pulse bg-surface-muted" />
          ))}
        {!loading &&
          pageRows.map((r) => {
            const id = rowKey(r);
            const isSel = sel.has(id);
            const [first, ...rest] = columns;
            return (
              <div
                key={id}
                onClick={
                  onRowClick
                    ? (e) => {
                        if ((e.target as HTMLElement).closest('button,a,input,label')) return;
                        onRowClick(r);
                      }
                    : undefined
                }
                className={`card p-4 ${isSel ? 'bg-accent-50/50' : ''} ${onRowClick ? 'cursor-pointer active:bg-surface-muted' : ''}`}
              >
                <div className="flex items-start gap-3">
                  {selectable && (
                    <input
                      type="checkbox"
                      className={`${CHECK} mt-1`}
                      checked={isSel}
                      onChange={() => toggleOne(id)}
                      aria-label="Select row"
                    />
                  )}
                  <div className="min-w-0 flex-1 text-[14px] text-ink">
                    {first &&
                      (first.render
                        ? first.render(r)
                        : String((r as Record<string, unknown>)[first.key] ?? ''))}
                  </div>
                </div>
                {rest.length > 0 && (
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line pt-3">
                    {rest.map((c) => (
                      <div key={c.key} className="min-w-0">
                        <dt className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                          {c.header}
                        </dt>
                        <dd className="mt-0.5 text-[13px] text-ink">
                          {c.render ? c.render(r) : String((r as Record<string, unknown>)[c.key] ?? '')}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            );
          })}
        {isEmpty && <div className="card">{empty ?? <DefaultEmpty />}</div>}
      </div>

      {!loading && total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <div className="text-[13px] text-ink-muted">
            {from}–{to} of {total}
          </div>
          <Pagination page={cur} pageSize={pageSize} total={total} onChange={setPage} />
        </div>
      )}
    </div>
  );
}
export default DataTable;
