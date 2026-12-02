import clsx from 'clsx';
import { Check, Minus, X } from 'lucide-react';
import type { AttendanceState } from '@api/admin';
import { Tooltip } from '@shared/ui/Tooltip';

/**
 * The iconic element. One attendance state as shape + colour + a small icon, so it reads without colour:
 * present = filled blue + check; absent = red ring + cross; going = light blue + dot; maybe = amber + "?";
 * notgoing = filled red + cross; noanswer = grey + dash; notmember = empty dashed circle.
 */
export interface AttendanceDotProps {
  state: AttendanceState;
  size?: 'sm' | 'md' | 'lg';
  title?: string;
}

export const ATTENDANCE_LABEL: Record<AttendanceState, string> = {
  present: 'Present',
  absent: 'Absent',
  going: 'Going',
  maybe: 'Maybe',
  notgoing: 'Not going',
  noanswer: 'No answer',
  notmember: 'Not a member',
};
const PX = { sm: 10, md: 16, lg: 22 } as const;
const ICON = { sm: 7, md: 10, lg: 14 } as const;
const SHELL: Record<AttendanceState, string> = {
  present: 'bg-att-present text-white',
  absent: 'border-2 border-att-notgoing text-att-notgoing',
  going: 'bg-att-going text-primary-900',
  maybe: 'bg-amber-400 text-primary-900',
  notgoing: 'bg-att-notgoing text-white',
  noanswer: 'bg-att-noanswer text-primary-500',
  notmember: 'border border-dashed border-line-strong text-ink-faint',
};

/** The dot without tooltip: use it when the caller already wraps it (AttendanceDots). */
export function AttendanceDotGlyph({
  state,
  size = 'md',
  label,
}: {
  state: AttendanceState;
  size?: 'sm' | 'md' | 'lg';
  label?: string;
}) {
  const px = PX[size];
  const icon = ICON[size];
  const sw = size === 'sm' ? 3.5 : 3;
  let glyph = null;
  if (state === 'present') glyph = <Check size={icon} strokeWidth={sw} aria-hidden />;
  else if (state === 'absent' || state === 'notgoing') glyph = <X size={icon} strokeWidth={sw} aria-hidden />;
  else if (state === 'noanswer') glyph = <Minus size={icon} strokeWidth={sw} aria-hidden />;
  else if (state === 'going')
    glyph = (
      <span
        className="rounded-full bg-current"
        style={{ width: Math.max(3, px * 0.3), height: Math.max(3, px * 0.3) }}
        aria-hidden
      />
    );
  else if (state === 'maybe')
    glyph = (
      <span className="font-bold leading-none" style={{ fontSize: Math.max(7, px * 0.62) }} aria-hidden>
        ?
      </span>
    );
  return (
    <span
      role="img"
      aria-label={label ?? ATTENDANCE_LABEL[state]}
      className={clsx(
        'inline-flex shrink-0 items-center justify-center rounded-full box-border',
        SHELL[state],
      )}
      style={{ width: px, height: px }}
    >
      {size === 'sm' && state === 'maybe' ? null : glyph}
    </span>
  );
}

export function AttendanceDot({ state, size = 'md', title }: AttendanceDotProps) {
  const dot = <AttendanceDotGlyph state={state} size={size} label={title ?? ATTENDANCE_LABEL[state]} />;
  return title ? <Tooltip label={title}>{dot}</Tooltip> : dot;
}

export default AttendanceDot;
