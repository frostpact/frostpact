import clsx from 'clsx';
import type { AttendanceState } from '@api/admin';
import { ATTENDANCE_LABEL, AttendanceDotGlyph } from './AttendanceDot';

/** Legend of the attendance states, each with its dot. */
export interface AttendanceLegendProps {
  compact?: boolean;
}

const ORDER: { state: AttendanceState; hint: string }[] = [
  { state: 'present', hint: 'Marked present by staff' },
  { state: 'absent', hint: 'Marked absent by staff' },
  { state: 'going', hint: 'Answered Going, not marked yet' },
  { state: 'maybe', hint: 'Answered Maybe, not marked yet' },
  { state: 'notgoing', hint: 'Answered Not going' },
  { state: 'noanswer', hint: 'No answer given' },
  { state: 'notmember', hint: 'Not in the alliance at that time' },
];

export function AttendanceLegend({ compact }: AttendanceLegendProps) {
  return (
    <ul
      aria-label="Attendance legend"
      className={clsx('m-0 flex list-none flex-wrap p-0', compact ? 'gap-x-3 gap-y-1.5' : 'gap-x-5 gap-y-2')}
    >
      {ORDER.map(({ state, hint }) => (
        <li
          key={state}
          className={clsx(
            'inline-flex items-center gap-1.5',
            compact ? 'text-xs text-ink-muted' : 'text-sm text-ink',
          )}
          title={compact ? hint : undefined}
        >
          <AttendanceDotGlyph state={state} size={compact ? 'md' : 'lg'} />
          <span>{ATTENDANCE_LABEL[state]}</span>
          {!compact && <span className="hidden text-xs text-ink-faint sm:inline">· {hint}</span>}
        </li>
      ))}
    </ul>
  );
}

export default AttendanceLegend;
