import clsx from 'clsx';
import { avatarColor } from '@shared/lib/colors';
import { initials } from '@shared/lib/format';

/** Initials avatar with a deterministic colour (avatarColor). */
export interface MemberAvatarProps {
  name: string;
  size?: 'sm' | 'md' | 'lg';
}

const SIZE = {
  sm: 'h-7 w-7 text-[11px]',
  md: 'h-9 w-9 text-[13px]',
  lg: 'h-12 w-12 text-base',
};

export function MemberAvatar({ name, size = 'md' }: MemberAvatarProps) {
  return (
    <span
      role="img"
      aria-label={name}
      className={clsx(
        'inline-flex shrink-0 items-center justify-center rounded-full font-display font-semibold text-white select-none ring-2 ring-surface',
        SIZE[size],
      )}
      style={{ backgroundColor: avatarColor(name) }}
    >
      {initials(name)}
    </span>
  );
}

export default MemberAvatar;
