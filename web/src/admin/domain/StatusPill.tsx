import clsx from 'clsx';
import {
  GIFTCODE_STATUS_LABEL,
  MEMBER_STATUS_LABEL,
  OCCURRENCE_STATUS_LABEL,
  REDEMPTION_STATUS_LABEL,
} from './labels';

/** Status chip: coloured dot + label (labels from the *_LABEL maps in types.ts). Text stays on the ink token so it reads in both themes. */
export interface StatusPillProps {
  kind: 'member' | 'event' | 'occurrence' | 'giftcode' | 'redemption' | 'donation' | 'alliance';
  value: string;
}

type Tone = 'success' | 'warning' | 'danger' | 'neutral' | 'info';
type Entry = { label: string; tone: Tone };

const MEMBER: Record<string, Tone> = {
  pending: 'warning',
  approved: 'success',
  rejected: 'danger',
  left: 'neutral',
};
const OCCURRENCE: Record<string, Tone> = {
  scheduled: 'info',
  posted: 'info',
  done: 'neutral',
  skipped: 'neutral',
};
const GIFTCODE: Record<string, Tone> = {
  validating: 'info',
  active: 'info',
  completed: 'success',
  invalid: 'danger',
  expired: 'neutral',
  used_up: 'warning',
};
const REDEMPTION: Record<string, Tone> = {
  pending: 'neutral',
  success: 'success',
  already_claimed: 'info',
  failed: 'danger',
  skipped: 'neutral',
};
const EVENT: Record<string, Entry> = {
  active: { label: 'Active', tone: 'success' },
  paused: { label: 'Paused', tone: 'warning' },
};
const ALLIANCE: Record<string, Entry> = {
  active: { label: 'Active', tone: 'success' },
  archived: { label: 'Archived', tone: 'neutral' },
};
const DONATION: Record<string, Entry> = {
  announced: { label: 'Announced', tone: 'success' },
  not_announced: { label: 'Not announced', tone: 'neutral' },
  test: { label: 'Test', tone: 'warning' },
};

const BG: Record<Tone, string> = {
  success: 'bg-success/10',
  warning: 'bg-amber-400/20',
  danger: 'bg-danger/10',
  neutral: 'bg-surface-muted',
  info: 'bg-accent/15',
};
const DOT: Record<Tone, string> = {
  success: 'bg-success',
  warning: 'bg-amber-500',
  danger: 'bg-danger',
  neutral: 'bg-ink-faint',
  info: 'bg-accent-400',
};

function resolve(kind: StatusPillProps['kind'], value: string): Entry {
  const from = (labels: Record<string, string>, tones: Record<string, Tone>): Entry => ({
    label: labels[value] ?? value,
    tone: tones[value] ?? 'neutral',
  });
  switch (kind) {
    case 'member':
      return from(MEMBER_STATUS_LABEL, MEMBER);
    case 'occurrence':
      return from(OCCURRENCE_STATUS_LABEL, OCCURRENCE);
    case 'giftcode':
      return from(GIFTCODE_STATUS_LABEL, GIFTCODE);
    case 'redemption':
      return from(REDEMPTION_STATUS_LABEL, REDEMPTION);
    case 'event':
      return EVENT[value] ?? { label: value, tone: 'neutral' };
    case 'alliance':
      return ALLIANCE[value] ?? { label: value, tone: 'neutral' };
    case 'donation':
      return (
        DONATION[
          value
            .trim()
            .toLowerCase()
            .replace(/[\s-]+/g, '_')
        ] ?? { label: value, tone: 'neutral' }
      );
  }
}

export function StatusPill({ kind, value }: StatusPillProps) {
  const { label, tone } = resolve(kind, value);
  return (
    <span
      className={clsx('chip whitespace-nowrap', BG[tone], tone === 'neutral' ? 'text-ink-muted' : 'text-ink')}
    >
      <span className={clsx('h-1.5 w-1.5 shrink-0 rounded-full', DOT[tone])} aria-hidden />
      {label}
    </span>
  );
}

export default StatusPill;
