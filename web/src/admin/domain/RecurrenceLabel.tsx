import type { Recurrence } from '@api/admin';
import { fmtDateShort, fmtTime } from '@shared/lib/format';

/** "Every 2 days at 19:30 UTC", "Every week on Tue, Thu at 14:00 UTC", "Only once · 3 Dec, 19:30 UTC". */
export interface RecurrenceLabelProps {
  recurrence: Recurrence;
  anchorAt: string;
}

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function recurrenceText(recurrence: Recurrence, anchorAt: string): string {
  const time = fmtTime(anchorAt);
  switch (recurrence.kind) {
    case 'once':
      return `Only once · ${fmtDateShort(anchorAt)}, ${time}`;
    case 'every_n_days':
      return recurrence.days === 1 ? `Every day at ${time}` : `Every ${recurrence.days} days at ${time}`;
    case 'weekly': {
      const days = [...new Set(recurrence.weekdays)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
      if (days.length === 7) return `Every day at ${time}`;
      if (days.length === 0) return `Every week at ${time}`;
      return `Every week on ${days.map((d) => DAY[d]).join(', ')} at ${time}`;
    }
  }
}

export function RecurrenceLabel({ recurrence, anchorAt }: RecurrenceLabelProps) {
  return <span className="text-sm text-ink-muted">{recurrenceText(recurrence, anchorAt)}</span>;
}

export default RecurrenceLabel;
