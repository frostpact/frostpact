import type { ReactNode } from 'react';
import clsx from 'clsx';
import { Breadcrumb } from './Breadcrumb';
import type { BreadcrumbProps } from './Breadcrumb';

export interface PageHeaderProps {
  title: string;
  count?: number;
  subtitle?: string;
  breadcrumb?: BreadcrumbProps['items'];
  actions?: ReactNode;
  className?: string;
}

/** Standard page header: breadcrumb, title with counter, subtitle and actions. */
export function PageHeader({ title, count, subtitle, breadcrumb, actions, className }: PageHeaderProps) {
  return (
    <header className={clsx('mb-6', className)}>
      {breadcrumb && breadcrumb.length > 0 && <Breadcrumb items={breadcrumb} className="mb-4" />}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <h1 className="font-display text-[26px] font-bold leading-tight tracking-tight text-primary">
              {title}
            </h1>
            {count !== undefined && (
              <span className="inline-flex h-7 items-center rounded-lg bg-primary px-2.5 text-[13px] font-semibold text-accent">
                {count}
              </span>
            )}
          </div>
          {subtitle && <p className="mt-1 text-sm text-ink-muted">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}
export default PageHeader;
