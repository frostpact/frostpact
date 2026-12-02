import type { MouseEvent, ReactNode } from 'react';
import type { Verdict } from '@api/core';
import { Tooltip } from '@shared/ui/Tooltip';

/** Wraps an action: allowed renders the children untouched; not allowed renders them disabled (no click, no focus inside) with the reason as tooltip. */
export interface PermissionHintProps {
  verdict: Verdict;
  children: ReactNode;
}

export function PermissionHint({ verdict, children }: PermissionHintProps) {
  if (verdict.ok) return <>{children}</>;
  const block = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <Tooltip label={verdict.reason}>
      <span
        aria-disabled="true"
        tabIndex={0}
        onClickCapture={block}
        className="inline-flex cursor-not-allowed rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
      >
        <span inert className="inline-flex pointer-events-none opacity-60">
          {children}
        </span>
        <span className="sr-only">{verdict.reason}</span>
      </span>
    </Tooltip>
  );
}

export default PermissionHint;
