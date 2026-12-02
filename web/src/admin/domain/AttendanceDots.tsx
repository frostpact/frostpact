import type { AttendanceState } from '@api/admin';
import { Tooltip } from '@shared/ui/Tooltip';
import { AttendanceDotGlyph } from './AttendanceDot';

/** The "last 8 events" row of dots, oldest left; one tooltip per dot (e.g. "Bear Trap 1 · 22 Nov · Present"). */
export interface AttendanceDotsProps {
  items: { state: AttendanceState; label: string }[];
  size?: 'sm' | 'md';
}

export function AttendanceDots({ items, size = 'sm' }: AttendanceDotsProps) {
  if (items.length === 0)
    return (
      <span className="text-ink-faint text-sm" aria-label="No events yet">
        —
      </span>
    );
  return (
    <span
      role="group"
      aria-label="Attendance at recent events, oldest first"
      className="inline-flex items-center gap-1"
    >
      {items.map((it, i) => (
        <Tooltip key={i} label={it.label}>
          <AttendanceDotGlyph state={it.state} size={size} label={it.label} />
        </Tooltip>
      ))}
    </span>
  );
}

export default AttendanceDots;
