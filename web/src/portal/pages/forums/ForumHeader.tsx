import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';

/** The bar of a page of the forums: the way back, the title, and what the page puts on the right. */
export function ForumHeader({
  title,
  backTo,
  backLabel,
  children,
}: {
  title: string | null;
  backTo: string;
  backLabel: string;
  children?: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-10 flex items-center gap-1 border-b border-line bg-surface px-2 pt-[env(safe-area-inset-top)]">
      <Link
        to={backTo}
        aria-label={backLabel}
        className="grid h-12 w-12 shrink-0 place-items-center text-ink"
      >
        <ChevronLeft size={24} aria-hidden="true" />
      </Link>
      {title !== null && (
        <h1 className="min-w-0 flex-1 truncate font-display text-lg font-bold text-primary dark:text-white">
          {title}
        </h1>
      )}
      {children}
    </header>
  );
}
