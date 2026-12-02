import clsx from 'clsx';
import { Heart } from 'lucide-react';
import { EXTERNAL, SUPPORT_URL } from '@shared/lib/project';

const LABEL = 'Support Frostpact';

/** The "Support Frostpact" entry of the sidebar: an external link, in every role; the closed bar shows only the icon. */
export function SupportLink({ collapsed, className }: { collapsed: boolean; className: string }) {
  return (
    <a
      href={SUPPORT_URL}
      {...EXTERNAL}
      title={collapsed ? LABEL : undefined}
      aria-label={collapsed ? `${LABEL} (opens in a new tab)` : undefined}
      className={clsx(className, 'text-ink/70', collapsed ? 'justify-center w-11 mx-auto' : 'px-3')}
    >
      <Heart className="h-4 w-4 shrink-0" />
      {!collapsed && <span className="truncate">{LABEL}</span>}
      {!collapsed && <span className="sr-only"> (opens in a new tab)</span>}
    </a>
  );
}
