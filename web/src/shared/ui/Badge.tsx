import type { ReactNode } from 'react';
import clsx from 'clsx';

export interface BadgeProps {
  tone?: 'neutral' | 'primary' | 'accent' | 'success' | 'warning' | 'danger' | 'info';
  dot?: boolean;
  children?: ReactNode;
}

const TONE = {
  neutral: 'bg-surface-muted text-ink-muted',
  primary: 'bg-primary text-white',
  accent: 'bg-accent-50 text-primary',
  success: 'bg-success/10 text-[#1c7a4c]',
  warning: 'bg-warning text-amber-800',
  danger: 'bg-danger/10 text-danger',
  info: 'bg-info text-primary',
};
const DOT = {
  neutral: 'bg-ink-faint',
  primary: 'bg-white',
  accent: 'bg-accent',
  success: 'bg-success',
  warning: 'bg-amber-600',
  danger: 'bg-danger',
  info: 'bg-primary-400',
};

export function Badge({ tone = 'neutral', dot, children }: BadgeProps) {
  return (
    <span className={clsx('chip whitespace-nowrap', TONE[tone])}>
      {dot && <span className={clsx('h-1.5 w-1.5 rounded-full', DOT[tone])} aria-hidden />}
      {children}
    </span>
  );
}

export default Badge;
