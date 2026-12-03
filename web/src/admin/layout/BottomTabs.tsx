import { useRef } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { CalendarCheck, CalendarDays, Ellipsis, House, Users, type LucideIcon } from 'lucide-react';
import { useScope } from '@admin/lib/scope';
import { isOpen } from '@admin/routes';
import { useUi } from '@admin/store/ui';
import { useScrollPadding } from '@shared/lib/scrollPadding';

const TABS: { to: string; label: string; icon: LucideIcon }[] = [
  { to: '/overview', label: 'Overview', icon: House },
  { to: '/members', label: 'Members', icon: Users },
  { to: '/events', label: 'Events', icon: CalendarDays },
  { to: '/attendance', label: 'Attendance', icon: CalendarCheck },
];

const tab =
  'relative flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 h-14 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60';
const bar =
  'before:absolute before:top-0 before:left-1/2 before:-translate-x-1/2 before:h-[3px] before:w-8 before:rounded-b-full before:bg-accent';

/** Mobile bottom tab bar (below lg): the main pages of this release + More (opens the sidebar drawer). */
export function BottomTabs({ className }: { className?: string }) {
  const { pathname } = useLocation();
  const open = useUi((s) => s.sidebarOpen);
  const setSidebar = useUi((s) => s.setSidebar);
  const { me } = useScope();
  const tabs = TABS.filter((t) => isOpen(t.to, me));
  const inTabs = tabs.some((t) => pathname === t.to || pathname.startsWith(t.to + '/'));
  const moreActive = open || !inTabs;
  // The page scrolls under the tabs: a focused control stops above them (none from lg, where they are hidden).
  const ref = useRef<HTMLElement>(null);
  useScrollPadding(ref, 'bottom');

  return (
    <nav
      ref={ref}
      aria-label="Quick navigation"
      className={clsx(
        'lg:hidden fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/90 backdrop-blur-md pb-[env(safe-area-inset-bottom)]',
        className,
      )}
    >
      <div className="flex items-stretch px-1">
        {tabs.map((t) => {
          const Icon = t.icon;
          return (
            <NavLink
              key={t.to}
              to={t.to}
              className={({ isActive }) =>
                clsx(tab, isActive && !open ? clsx('text-primary font-semibold', bar) : 'text-ink-muted')
              }
            >
              <Icon className="h-5 w-5" />
              <span className="truncate max-w-full px-1">{t.label}</span>
            </NavLink>
          );
        })}
        <button
          type="button"
          onClick={() => setSidebar(!open)}
          aria-label="More"
          aria-expanded={open}
          className={clsx(tab, moreActive ? clsx('text-primary font-semibold', bar) : 'text-ink-muted')}
        >
          <Ellipsis className="h-5 w-5" />
          <span>More</span>
        </button>
      </div>
    </nav>
  );
}
export default BottomTabs;
