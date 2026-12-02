import { useId } from 'react';
import { motion } from 'framer-motion';
import clsx from 'clsx';

export interface TabItem {
  key: string;
  label: string;
  count?: number;
}
export interface TabsProps {
  items: TabItem[];
  value: string;
  onChange: (key: string) => void;
  variant?: 'pill' | 'underline';
}

export function Tabs({ items, value, onChange, variant = 'pill' }: TabsProps) {
  const id = useId();
  if (variant === 'underline') {
    return (
      <div role="tablist" className="flex items-center gap-1 border-b border-line overflow-x-auto">
        {items.map((it) => {
          const active = it.key === value;
          return (
            <button
              key={it.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onChange(it.key)}
              className={clsx(
                'relative inline-flex items-center gap-2 px-3 h-10 text-sm font-medium whitespace-nowrap transition-colors rounded-t-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
                active ? 'text-ink' : 'text-ink-muted hover:text-ink',
              )}
            >
              {it.label}
              {it.count !== undefined && (
                <span
                  className={clsx(
                    'inline-flex min-w-[20px] h-5 px-1.5 items-center justify-center rounded-full text-[11px] font-semibold',
                    active ? 'bg-accent text-primary' : 'bg-surface-muted text-ink-muted',
                  )}
                >
                  {it.count}
                </span>
              )}
              {active && (
                <motion.span
                  layoutId={`tab-underline-${id}`}
                  transition={{ duration: 0.2 }}
                  className="absolute left-2 right-2 -bottom-px h-0.5 rounded-full bg-accent"
                />
              )}
            </button>
          );
        })}
      </div>
    );
  }
  return (
    <div
      role="tablist"
      className="inline-flex max-w-full items-center gap-1 p-1 rounded-xl bg-surface-muted overflow-x-auto"
    >
      {items.map((it) => {
        const active = it.key === value;
        return (
          <button
            key={it.key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(it.key)}
            className={clsx(
              'relative inline-flex items-center gap-2 px-3 h-8 rounded-lg text-[13px] font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
              active ? 'text-primary' : 'text-ink-muted hover:text-ink',
            )}
          >
            {active && (
              <motion.span
                layoutId={`tab-pill-${id}`}
                transition={{ duration: 0.2 }}
                className="absolute inset-0 rounded-lg bg-accent shadow-card"
              />
            )}
            <span className="relative">{it.label}</span>
            {it.count !== undefined && (
              <span
                className={clsx(
                  'relative inline-flex min-w-[20px] h-5 px-1.5 items-center justify-center rounded-full text-[11px] font-semibold',
                  active ? 'bg-primary/10 text-primary' : 'bg-surface text-ink-muted',
                )}
              >
                {it.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export default Tabs;
