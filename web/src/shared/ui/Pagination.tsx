import { ChevronLeft, ChevronRight } from 'lucide-react';

export interface PaginationProps {
  /** Current page, 1-based */
  page: number;
  pageSize: number;
  total: number;
  onChange: (page: number) => void;
}

/** Window of at most 5 numbers with ellipses: 1 … 4 5 6 … 12 */
function windowPages(page: number, pages: number): (number | 'l' | 'r')[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const out: (number | 'l' | 'r')[] = [1];
  let start = Math.max(2, page - 1);
  let end = Math.min(pages - 1, page + 1);
  if (page <= 3) {
    start = 2;
    end = 4;
  }
  if (page >= pages - 2) {
    start = pages - 3;
    end = pages - 1;
  }
  if (start > 2) out.push('l');
  for (let i = start; i <= end; i++) out.push(i);
  if (end < pages - 1) out.push('r');
  out.push(pages);
  return out;
}

const BASE =
  'inline-flex h-8 min-w-8 items-center justify-center rounded-lg px-2 text-[13px] font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-40';

export function Pagination({ page, pageSize, total, onChange }: PaginationProps) {
  const pages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  const cur = Math.min(Math.max(1, page), pages);
  if (pages <= 1) return null;
  const go = (p: number) => {
    if (p >= 1 && p <= pages && p !== cur) onChange(p);
  };

  return (
    <nav aria-label="Pagination" className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => go(cur - 1)}
        disabled={cur === 1}
        aria-label="Previous page"
        className={`${BASE} text-ink-muted hover:bg-surface-muted hover:text-ink active:scale-95`}
      >
        <ChevronLeft className="h-4 w-4" />
      </button>
      {windowPages(cur, pages).map((p, i) =>
        typeof p === 'number' ? (
          <button
            key={p}
            type="button"
            onClick={() => go(p)}
            aria-label={`Page ${p}`}
            aria-current={p === cur ? 'page' : undefined}
            className={`${BASE} ${p === cur ? 'bg-primary text-white shadow-card' : 'text-ink-muted hover:bg-surface-muted hover:text-ink active:scale-95'}`}
          >
            {p}
          </button>
        ) : (
          <span
            key={`${p}${i}`}
            aria-hidden
            className="inline-flex h-8 w-6 items-center justify-center text-ink-faint"
          >
            …
          </span>
        ),
      )}
      <button
        type="button"
        onClick={() => go(cur + 1)}
        disabled={cur === pages}
        aria-label="Next page"
        className={`${BASE} text-ink-muted hover:bg-surface-muted hover:text-ink active:scale-95`}
      >
        <ChevronRight className="h-4 w-4" />
      </button>
    </nav>
  );
}
export default Pagination;
