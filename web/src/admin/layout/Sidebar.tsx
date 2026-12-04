import { useEffect } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import clsx from 'clsx';
import {
  CalendarCheck,
  CalendarDays,
  Gift,
  HandCoins,
  Handshake,
  House,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Settings,
  Shield,
  Sparkles,
  UserPlus,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Logo } from '@admin/domain';
import { useScope } from '@admin/lib/scope';
import { isOpen } from '@admin/routes';
import { useUi } from '@admin/store/ui';
import { PoweredBy } from '@shared/ui/PoweredBy';
import { PortalChatLink } from './PortalChatLink';
import { SupportLink } from './SupportLink';

interface NavEntry {
  to: string;
  label: string;
  icon: LucideIcon;
}

const linkBase =
  'group relative flex shrink-0 items-center gap-3 h-10 rounded-xl text-[13px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60';
const linkIdle = 'text-ink-muted hover:bg-surface-muted hover:text-ink';
const linkActive =
  'bg-primary-50 text-primary font-semibold before:absolute before:-left-3 before:top-2 before:bottom-2 before:w-[3px] before:rounded-r-full before:bg-accent';

/** The menu; an entry shows only once its page is released. */
const ALLIANCE: NavEntry[] = [
  { to: '/overview', label: 'Overview', icon: House },
  { to: '/members', label: 'Members', icon: Users },
  { to: '/diplomats', label: 'Diplomats', icon: Handshake },
  { to: '/requests', label: 'Requests', icon: UserPlus },
  { to: '/events', label: 'Events', icon: CalendarDays },
  { to: '/attendance', label: 'Attendance', icon: CalendarCheck },
  { to: '/gift-codes', label: 'Gift codes', icon: Gift },
];
const ADMIN: NavEntry[] = [
  { to: '/donations', label: 'Donations', icon: HandCoins },
  { to: '/alliances', label: 'Alliances', icon: Shield },
  { to: '/portal-channels', label: 'Portal channels', icon: MessagesSquare },
  { to: '/ai-usage', label: 'AI usage', icon: Sparkles },
];
const MORE: NavEntry[] = [
  { to: '/activity', label: 'Activity', icon: ScrollText },
  { to: '/settings', label: 'Settings', icon: Settings },
];

function NavItem({ item, collapsed }: { item: NavEntry; collapsed: boolean }) {
  const Icon = item.icon;
  return (
    <NavLink
      to={item.to}
      title={collapsed ? item.label : undefined}
      aria-label={collapsed ? item.label : undefined}
      className={({ isActive }) =>
        clsx(linkBase, isActive ? linkActive : linkIdle, collapsed ? 'justify-center w-11 mx-auto' : 'px-3')
      }
    >
      <Icon className="h-4 w-4 shrink-0" />
      {!collapsed && <span className="truncate">{item.label}</span>}
    </NavLink>
  );
}

function SectionLabel({ label, collapsed, first }: { label: string; collapsed: boolean; first?: boolean }) {
  if (collapsed) return first ? null : <div className="my-2 mx-3 border-t border-line" />;
  return (
    <div
      className={clsx(
        'px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-faint',
        !first && 'pt-4',
      )}
    >
      {label}
    </div>
  );
}

function SidebarContent({ collapsed, onClose }: { collapsed: boolean; onClose?: () => void }) {
  const toggleCollapsed = useUi((s) => s.toggleCollapsed);
  const { me, admin, alliances } = useScope();
  // The entries of the pages this staff member can open: released, their part of the bot on.
  const released = (entries: NavEntry[]) => entries.filter((e) => isOpen(e.to, me));
  const adminItems = admin ? released(ADMIN) : [];

  const own = admin ? null : me.alliance;
  const scopeName = own ? own.name : 'All alliances';
  const scopeTag = own ? own.tag : 'ALL';
  const states = [...new Set(alliances.map((a) => a.state))];
  const members = alliances.reduce((n, a) => n + (a.approvedMembers ?? 0), 0);
  const scopeSub = own
    ? `State ${own.state}`
    : `${states.length === 1 ? `State ${states[0]}` : `${states.length} states`} · ${members} members`;

  return (
    <div className="flex h-full flex-col">
      <div
        className={clsx(
          'relative flex items-center h-16 shrink-0 border-b border-line',
          collapsed ? 'justify-center px-2' : 'justify-between pl-5 pr-3',
        )}
      >
        {collapsed ? <Logo variant="mark" size={18} /> : <Logo size={22} />}
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="btn-ghost h-9 w-9 !px-0 rounded-lg"
          >
            <X className="h-4 w-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand' : 'Collapse'}
            className={clsx(
              'btn-ghost h-9 w-9 !px-0 rounded-lg',
              collapsed && 'absolute top-[70px] left-1/2 -translate-x-1/2',
            )}
          >
            {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </button>
        )}
      </div>

      <nav
        className={clsx(
          'flex-1 overflow-y-auto overflow-x-hidden py-4 flex flex-col gap-1',
          collapsed ? 'px-2 pt-12' : 'px-3',
        )}
        aria-label="Main navigation"
      >
        <SectionLabel label="Alliance" collapsed={collapsed} first />
        {released(ALLIANCE).map((i) => (
          <NavItem key={i.to} item={i} collapsed={collapsed} />
        ))}
        {adminItems.length > 0 && (
          <>
            <SectionLabel label="Admin" collapsed={collapsed} />
            {adminItems.map((i) => (
              <NavItem key={i.to} item={i} collapsed={collapsed} />
            ))}
          </>
        )}
        <SectionLabel label="More" collapsed={collapsed} />
        {released(MORE).map((i) => (
          <NavItem key={i.to} item={i} collapsed={collapsed} />
        ))}
        <PortalChatLink
          url={me.portalChatUrl}
          collapsed={collapsed}
          className={clsx(linkBase, 'hover:bg-surface-muted hover:text-ink')}
        />
        <SupportLink
          collapsed={collapsed}
          className={clsx(linkBase, 'hover:bg-surface-muted hover:text-ink')}
        />
      </nav>

      <div className={clsx('shrink-0 border-t border-line', collapsed ? 'p-2' : 'p-3')}>
        {collapsed ? (
          <div className="flex flex-col items-center gap-2 py-1">
            <div
              title={`${scopeName} · ${scopeSub}`}
              className="h-9 w-9 rounded-xl bg-primary text-accent font-display font-bold text-[11px] flex items-center justify-center"
            >
              {scopeTag}
            </div>
            <span title="Bot status: online" className="h-2 w-2 rounded-full bg-success" />
          </div>
        ) : (
          <>
            <div className="rounded-2xl border border-line bg-surface-muted/70 p-3 flex items-center gap-3">
              <div className="h-9 w-9 shrink-0 rounded-xl bg-primary text-accent font-display font-bold text-[11px] tracking-wide flex items-center justify-center">
                {scopeTag}
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-ink truncate">{scopeName}</div>
                <div className="text-[11px] text-ink-muted truncate">{scopeSub}</div>
              </div>
            </div>
            <div className="mt-2 px-3 h-8 flex items-center gap-2 text-[11px] text-ink-muted">
              <span className="relative flex h-2 w-2" aria-hidden="true">
                <span className="absolute inline-flex h-full w-full rounded-full bg-success opacity-50 animate-ping" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-success" />
              </span>
              Bot status: <span className="font-semibold text-ink">online</span>
            </div>
            <PoweredBy className="mt-1 px-3 leading-4" />
          </>
        )}
      </div>
    </div>
  );
}

/** Staff sidebar: fixed column on desktop (collapsible to an icon rail), off-canvas drawer below lg. */
export function Sidebar({ className }: { className?: string }) {
  const collapsed = useUi((s) => s.sidebarCollapsed);
  const open = useUi((s) => s.sidebarOpen);
  const setSidebar = useUi((s) => s.setSidebar);
  const { pathname } = useLocation();

  useEffect(() => {
    setSidebar(false);
  }, [pathname, setSidebar]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSidebar(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setSidebar]);

  return (
    <>
      <aside
        className={clsx(
          'hidden lg:block shrink-0 sticky top-0 self-start h-screen border-r border-line bg-surface transition-[width] duration-200 ease-out',
          collapsed ? 'w-[76px]' : 'w-[264px]',
          className,
        )}
      >
        <SidebarContent collapsed={collapsed} />
      </aside>
      <AnimatePresence>
        {open && (
          <>
            <motion.div
              key="overlay"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="fixed inset-0 z-40 bg-primary-900/40 backdrop-blur-[2px] lg:hidden"
              onClick={() => setSidebar(false)}
              aria-hidden="true"
            />
            <motion.aside
              key="drawer"
              initial={{ x: -24, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: -24, opacity: 0 }}
              transition={{ duration: 0.22, ease: 'easeOut' }}
              className="fixed inset-y-0 left-0 z-50 w-[264px] max-w-[85vw] bg-surface border-r border-line shadow-pop lg:hidden pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
              role="dialog"
              aria-modal="true"
              aria-label="Menu"
            >
              <SidebarContent collapsed={false} onClose={() => setSidebar(false)} />
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
export default Sidebar;
