import { Fragment } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import clsx from 'clsx';

interface BreadcrumbItem {
  label: string;
  to?: string;
}
export interface BreadcrumbProps {
  items: BreadcrumbItem[];
  className?: string;
}

/** Back arrow plus breadcrumb trail separated by "/". */
export function Breadcrumb({ items, className }: BreadcrumbProps) {
  const navigate = useNavigate();
  return (
    <nav aria-label="Breadcrumb" className={clsx('flex items-center gap-3', className)}>
      <button
        type="button"
        aria-label="Back"
        onClick={() => {
          // if opened directly (no internal history), go to the parent page instead of leaving the app
          const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
          if (idx > 0) {
            navigate(-1);
            return;
          }
          const parent = items
            .slice(0, -1)
            .reverse()
            .find((i) => i.to);
          navigate(parent?.to ?? '/overview');
        }}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-accent-300 bg-surface text-primary transition-all hover:bg-accent-50 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
      >
        <ChevronLeft className="h-4 w-4" />
      </button>
      <ol className="flex min-w-0 flex-wrap items-center gap-x-2 text-[13px]">
        {items.map((it, i) => {
          const last = i === items.length - 1;
          return (
            <Fragment key={i}>
              {i > 0 && (
                <li aria-hidden className="text-ink-faint">
                  /
                </li>
              )}
              <li className="min-w-0 truncate">
                {it.to && !last ? (
                  <Link
                    to={it.to}
                    className="rounded text-ink-muted transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
                  >
                    {it.label}
                  </Link>
                ) : (
                  <span
                    aria-current={last ? 'page' : undefined}
                    className={last ? 'font-medium text-ink' : 'text-ink-muted'}
                  >
                    {it.label}
                  </span>
                )}
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
export default Breadcrumb;
