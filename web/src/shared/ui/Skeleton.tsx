import clsx from 'clsx';

export interface SkeletonProps {
  className?: string;
}
export interface SkeletonRowsProps {
  rows?: number;
  className?: string;
}

/** Blocco placeholder animato. */
export function Skeleton({ className }: SkeletonProps) {
  return <div aria-hidden className={clsx('animate-pulse rounded-lg bg-surface-muted', className)} />;
}

/** List of table-style placeholder rows. */
export function SkeletonRows({ rows = 5, className }: SkeletonRowsProps) {
  return (
    <div role="status" aria-label="Loading" className={clsx('divide-y divide-line', className)}>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-4 px-4 py-3.5">
          <Skeleton className="h-8 w-8 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
          <Skeleton className="hidden h-6 w-24 rounded-full sm:block" />
          <Skeleton className="hidden h-3.5 w-16 md:block" />
        </div>
      ))}
    </div>
  );
}
export default Skeleton;
