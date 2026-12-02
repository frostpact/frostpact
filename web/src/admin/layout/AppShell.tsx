import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useLiveInvalidation } from '@admin/api/live';
import { useUi } from '@admin/store/ui';
import { BottomTabs } from './BottomTabs';
import { CommandPalette } from './CommandPalette';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';

/**
 * Staff area shell: sidebar (drawer below lg) + top bar + page content + ⌘K palette + mobile bottom tabs, and the
 * stream that keeps the pages fresh. Page transition is entry-only: an exit animation would eat the first click.
 */
export default function AppShell() {
  const { pathname } = useLocation();
  const theme = useUi((s) => s.theme);
  useLiveInvalidation();

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [pathname]);

  return (
    <div className="min-h-screen flex bg-surface-page">
      <Sidebar />
      <div className="flex-1 min-w-0 flex flex-col">
        <Topbar />
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pt-4 sm:pt-6 pb-[calc(5.5rem+env(safe-area-inset-bottom))] lg:pb-8">
          <motion.div
            key={pathname}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
          >
            <Outlet />
          </motion.div>
        </main>
      </div>
      <BottomTabs />
      <CommandPalette />
    </div>
  );
}
export { AppShell };
