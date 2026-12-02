import type { ReactNode } from 'react';
import clsx from 'clsx';

export interface CardProps {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  padded?: boolean;
  className?: string;
  children?: ReactNode;
}

export function Card({ title, subtitle, actions, padded = true, className, children }: CardProps) {
  const hasHeader = title || subtitle || actions;
  return (
    <section className={clsx('card', className)}>
      {hasHeader && (
        <header className="flex items-start justify-between gap-4 px-5 pt-5 pb-1">
          <div className="min-w-0">
            {title && (
              <h3 className="font-display font-semibold text-[16px] leading-6 text-ink truncate">{title}</h3>
            )}
            {subtitle && <p className="text-[13px] text-ink-muted mt-0.5">{subtitle}</p>}
          </div>
          {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
        </header>
      )}
      <div className={clsx(padded && 'p-5', padded && hasHeader && 'pt-4')}>{children}</div>
    </section>
  );
}

export default Card;
