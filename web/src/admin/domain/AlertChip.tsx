import clsx from 'clsx';
import { Clock, Gift, History, LogOut, MapPin, PenLine, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { MemberAlert } from '@api/admin';

/** Flag chip for members and requests: amber = needs a look, red = problem, ice = info, slate = FYI. */
export interface AlertChipProps {
  kind: MemberAlert['kind'];
  detail?: string;
}

const TONE = {
  warning: 'bg-warning text-amber-800',
  danger: 'bg-danger/10 text-danger',
  info: 'bg-accent-100 text-accent-700',
  neutral: 'bg-surface-muted text-ink-muted',
};
const META: Record<
  AlertChipProps['kind'],
  { icon: LucideIcon; tone: keyof typeof TONE; text: (d?: string) => string }
> = {
  mismatch: {
    icon: TriangleAlert,
    tone: 'warning',
    text: (d) => (d ? `Other alliance in game (${d})` : 'Other alliance in game'),
  },
  other_state: {
    icon: MapPin,
    tone: 'warning',
    text: (d) => (d ? `Other state in game (${d})` : 'Other state in game'),
  },
  left: { icon: LogOut, tone: 'danger', text: (d) => (d ? `Left the server · ${d}` : 'Left the server') },
  waiting: { icon: Clock, tone: 'warning', text: (d) => (d ? `Waiting ${d}` : 'Waiting') },
  manual: { icon: PenLine, tone: 'neutral', text: (d) => (d ? `Entered by hand · ${d}` : 'Entered by hand') },
  returning: { icon: History, tone: 'info', text: (d) => (d ? `Former member · ${d}` : 'Former member') },
  giftcodes_off: {
    icon: Gift,
    tone: 'neutral',
    text: (d) => (d ? `Gift codes off · ${d}` : 'Gift codes off'),
  },
};

export function AlertChip({ kind, detail }: AlertChipProps) {
  const { icon: Icon, tone, text } = META[kind];
  return (
    <span className={clsx('chip whitespace-nowrap', TONE[tone])}>
      <Icon size={12} strokeWidth={2.4} aria-hidden />
      {text(detail)}
    </span>
  );
}

export default AlertChip;
