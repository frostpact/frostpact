import { useRef } from 'react';
import { Bell } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { useT } from '../i18n';
import { bellLabel } from '../lib/notifications';
import { usePortal } from '../lib/session';
import { brand } from '@shared/lib/brand';
import { useScrollPadding } from '@shared/lib/scrollPadding';

/** The wordmark of the portal: the name of the installation in navy and the ice-blue dot of the panel's logo. */
export function Wordmark({ size = 22 }: { size?: number }) {
  return (
    <span
      className="inline-flex items-baseline font-display tracking-tight select-none"
      style={{ fontSize: size, lineHeight: 1 }}
      aria-hidden="true"
    >
      <span className="font-extrabold text-primary dark:text-white">{brand()}</span>
      <span
        className="inline-block rounded-full bg-accent"
        style={{ width: size * 0.22, height: size * 0.22, marginLeft: size * 0.08 }}
      />
    </span>
  );
}

/** `bell`: the link to Notifications with the count of the unread ones (the pages of a member, not the status page). */
export default function TopBar({ bell = false }: { bell?: boolean }) {
  const me = usePortal();
  const t = useT();
  // The page scrolls under the bar: a focused control stops below it.
  const ref = useRef<HTMLElement>(null);
  useScrollPadding(ref, 'top');
  return (
    <header
      ref={ref}
      className="sticky top-0 z-10 border-b border-line bg-surface/95 backdrop-blur pt-[env(safe-area-inset-top)]"
    >
      <div className="mx-auto flex h-12 max-w-lg items-center justify-between px-4">
        <Wordmark />
        <span className="flex min-w-0 items-center gap-2 pl-3">
          <span className="truncate text-sm font-medium text-ink-muted">{me.name}</span>
          {bell && (
            <NavLink
              to="/notifications"
              aria-label={bellLabel(me.notifications, t)}
              className="relative grid size-11 shrink-0 place-items-center rounded-full text-ink-muted hover:text-ink"
            >
              <Bell size={20} aria-hidden="true" />
              {me.notifications > 0 && (
                <span
                  aria-hidden="true"
                  className="absolute top-0.5 right-0.5 grid min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] leading-4 font-bold text-white"
                >
                  {me.notifications > 9 ? '9+' : me.notifications}
                </span>
              )}
            </NavLink>
          )}
        </span>
      </div>
    </header>
  );
}
