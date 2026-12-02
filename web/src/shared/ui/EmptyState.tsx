import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Inbox } from 'lucide-react';
import { motion } from 'framer-motion';
import clsx from 'clsx';

export interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  text?: string;
  action?: ReactNode;
  className?: string;
}

/** Centered empty state with an icon on an accent circle and a decorative dot pattern. */
export function EmptyState({ icon: Icon = Inbox, title, text, action, className }: EmptyStateProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className={clsx('flex flex-col items-center justify-center px-6 py-12 text-center', className)}
    >
      <div className="relative mb-5 flex h-24 w-24 items-center justify-center">
        <svg
          aria-hidden
          className="absolute inset-0 h-full w-full text-accent-300/70"
          viewBox="0 0 96 96"
          fill="currentColor"
        >
          {Array.from({ length: 6 }).flatMap((_, r) =>
            Array.from({ length: 6 }).map((_, c) => {
              const d = Math.hypot(r - 2.5, c - 2.5);
              return (
                <circle
                  key={`${r}-${c}`}
                  cx={8 + c * 16}
                  cy={8 + r * 16}
                  r={d > 3 ? 1 : d > 2.2 ? 1.6 : 2}
                  opacity={d > 3 ? 0.35 : 0.8}
                />
              );
            }),
          )}
        </svg>
        <div className="relative flex h-14 w-14 items-center justify-center rounded-full bg-accent-50 text-accent-600 ring-4 ring-surface">
          <Icon className="h-6 w-6" />
        </div>
      </div>
      <h3 className="font-display text-base font-semibold text-ink">{title}</h3>
      {text && <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-ink-muted">{text}</p>}
      {action && <div className="mt-5">{action}</div>}
    </motion.div>
  );
}
export default EmptyState;
