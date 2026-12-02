import clsx from 'clsx';
import { avatarColor } from '@shared/lib/colors';
import { initials } from '@shared/lib/format';

export interface AvatarProps {
  name: string;
  surname?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  colorKey?: string;
}

const SIZE = {
  xs: 'h-5 w-5 text-[9px]',
  sm: 'h-7 w-7 text-[11px]',
  md: 'h-9 w-9 text-[13px]',
  lg: 'h-12 w-12 text-base',
};

export function Avatar({ name, surname, size = 'md', colorKey }: AvatarProps) {
  const bg = avatarColor(colorKey ?? `${name}${surname ?? ''}`);
  return (
    <span
      className={clsx(
        'inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white ring-2 ring-surface select-none',
        SIZE[size],
      )}
      style={{ backgroundColor: bg }}
      aria-label={`${name} ${surname ?? ''}`.trim()}
      role="img"
    >
      {initials(name)}
    </span>
  );
}

export default Avatar;
