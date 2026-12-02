import { Link } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import { TrendingDown, TrendingUp } from 'lucide-react';
import clsx from 'clsx';

export interface KpiCardProps {
  icon: LucideIcon;
  value: string | number;
  label: string;
  trend?: { value: number; label: string };
  to?: string;
  tone?: 'accent' | 'primary' | 'neutral';
  className?: string;
}
const TONE = {
  accent: 'bg-accent-100 text-primary',
  primary: 'bg-primary text-accent',
  neutral: 'border border-accent-300 bg-surface text-primary',
};

/** KPI tile with icon, value, label and optional trend; clickable when `to` is set. */
export function KpiCard({ icon: Icon, value, label, trend, to, tone = 'accent', className }: KpiCardProps) {
  const up = trend ? trend.value >= 0 : true;
  const cls = clsx(
    'card group flex items-center gap-4 p-5 transition-all duration-200',
    to &&
      'hover:-translate-y-1 hover:shadow-pop focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
    className,
  );
  const body = (
    <>
      <span
        className={clsx(
          'flex h-12 w-12 shrink-0 items-center justify-center rounded-xl transition-transform duration-200 group-hover:scale-105',
          TONE[tone],
        )}
      >
        <Icon className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-display text-[28px] font-bold leading-none tracking-tight text-ink">
          {value}
        </span>
        <span className="mt-1.5 block text-[13px] leading-snug text-ink-muted">{label}</span>
        {trend && (
          <span
            className={clsx(
              'chip mt-2 h-5 px-2 text-[11px]',
              up ? 'bg-accent-50 text-accent-700' : 'bg-danger/10 text-danger',
            )}
          >
            {up ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
            {trend.value > 0 ? '+' : ''}
            {trend.value}% {trend.label}
          </span>
        )}
      </span>
    </>
  );
  return to ? (
    <Link to={to} className={cls}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}
export default KpiCard;
