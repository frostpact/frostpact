import clsx from 'clsx';
import { brand, brandMark } from '@shared/lib/brand';

export interface LogoProps {
  /** font size of the wordmark in px (the mark is 1.3x this) */
  size?: number;
  /** default = navy on light; neg = white on navy; mark = rounded navy square with the ice-blue initial of the name */
  variant?: 'default' | 'neg' | 'mark';
  className?: string;
}

/** The wordmark of the panel: the name of the installation in lower case (navy), an ice-blue dot, "admin" (Manrope). */
export function Logo({ size = 24, variant = 'default', className }: LogoProps) {
  const name = brand().toLowerCase();
  const label = `${name} admin`;
  if (variant === 'mark') {
    const box = Math.round(size * 1.3);
    return (
      <span
        role="img"
        aria-label={label}
        className={clsx(
          'inline-flex shrink-0 items-center justify-center rounded-xl bg-primary font-display font-extrabold text-accent select-none',
          className,
        )}
        style={{ width: box, height: box, fontSize: size * 0.85, lineHeight: 1, paddingBottom: size * 0.08 }}
      >
        {brandMark(brand())}
      </span>
    );
  }
  const neg = variant === 'neg';
  return (
    <span
      role="img"
      aria-label={label}
      className={clsx(
        'inline-flex items-baseline font-display tracking-tight select-none whitespace-nowrap',
        className,
      )}
      style={{ fontSize: size, lineHeight: 1 }}
    >
      <span className={clsx('font-extrabold', neg ? 'text-white' : 'text-primary')}>{name}</span>
      <span
        aria-hidden="true"
        className="inline-block rounded-full bg-accent"
        style={{ width: size * 0.22, height: size * 0.22, marginLeft: size * 0.06, marginRight: size * 0.06 }}
      />
      <span className={clsx('font-semibold', neg ? 'text-white/70' : 'text-ink-muted')}>admin</span>
    </span>
  );
}
export default Logo;
