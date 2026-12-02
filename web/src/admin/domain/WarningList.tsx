import { CircleCheck, TriangleAlert } from 'lucide-react';

/** The warnings of a review card (the server's flags): an amber list, or "No warnings.". */
export function WarningList({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) {
    return (
      <p className="flex items-center gap-2 rounded-xl bg-surface-muted px-3 py-2 text-[13px] text-ink-muted">
        <CircleCheck className="h-4 w-4 shrink-0 text-success" aria-hidden />
        No warnings.
      </p>
    );
  }
  return (
    <ul className="space-y-1.5 rounded-xl bg-warning/50 px-3 py-2.5">
      {warnings.map((w) => (
        <li key={w} className="flex items-start gap-2 text-[13px] text-amber-800">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>{w}</span>
        </li>
      ))}
    </ul>
  );
}

export default WarningList;
