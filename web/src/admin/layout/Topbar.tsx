import { useRef } from 'react';
import { matchPath, useLocation } from 'react-router-dom';
import { useIsMutating } from '@tanstack/react-query';
import clsx from 'clsx';
import { Menu, Moon, Search, Sun } from 'lucide-react';
import { useScope } from '@admin/lib/scope';
import { ROUTES } from '@admin/routes';
import { useUi } from '@admin/store/ui';
import { brand } from '@shared/lib/brand';
import { useScrollPadding } from '@shared/lib/scrollPadding';
import { UserMenu } from './UserMenu';

const fixedSegments = (path: string) => path.split('/').filter((s) => s && !s.startsWith(':')).length;
/** Page title from ROUTES: the matching route with the most fixed segments wins. */
function routeTitle(pathname: string): string | null {
  const hits = ROUTES.filter((r) => r.path !== '/login' && matchPath({ path: r.path, end: true }, pathname));
  hits.sort((a, b) => fixedSegments(b.path) - fixedSegments(a.path));
  return hits[0]?.title ?? null;
}

const iconBtn =
  'relative inline-flex items-center justify-center h-9 w-9 rounded-xl text-ink-muted hover:bg-surface-muted hover:text-ink active:scale-95 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60';

/** Staff top bar: page title + scope, search (⌘K), the Saving/Saved indicator, theme, "Signed in as". */
export function Topbar() {
  const { pathname } = useLocation();
  const setSidebar = useUi((s) => s.setSidebar);
  const setPalette = useUi((s) => s.setPalette);
  const theme = useUi((s) => s.theme);
  const toggleTheme = useUi((s) => s.toggleTheme);
  // The indicator follows the changes in flight.
  const saving = useIsMutating() > 0;
  const { me, admin } = useScope();

  const pageTitle = routeTitle(pathname) ?? `${brand()} Admin`;
  const own = admin ? null : me.alliance;
  const scope = own ? `${own.name} [${own.tag}] · State ${own.state}` : 'All alliances';
  // The page scrolls under the bar: a focused control stops below it.
  const ref = useRef<HTMLElement>(null);
  useScrollPadding(ref, 'top');

  return (
    <header
      ref={ref}
      className="sticky top-0 z-30 shrink-0 border-b border-line bg-surface/80 backdrop-blur-md pt-[env(safe-area-inset-top)]"
    >
      <div className="h-16 flex items-center gap-2 sm:gap-3 px-4 sm:px-6 lg:px-8">
        <button
          type="button"
          onClick={() => setSidebar(true)}
          aria-label="Open menu"
          className={clsx(iconBtn, 'lg:hidden -ml-1')}
        >
          <Menu className="h-5 w-5" />
        </button>

        <div className="min-w-0">
          <h1 className="font-display text-base sm:text-lg font-bold text-ink leading-tight truncate">
            {pageTitle}
          </h1>
          <div className="text-[11px] text-ink-muted leading-tight truncate">{scope}</div>
        </div>

        <button
          type="button"
          onClick={() => setPalette(true)}
          aria-keyshortcuts="Meta+K Control+K"
          className="ml-auto md:ml-6 md:mr-auto shrink-0 md:shrink flex items-center gap-2 h-9 w-9 md:w-full md:max-w-[420px] justify-center md:justify-start md:px-3 rounded-xl border border-line bg-surface-muted/60 text-ink-faint hover:border-line-strong hover:bg-surface-muted hover:text-ink-muted transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        >
          <Search className="h-4 w-4 shrink-0" aria-hidden />
          {/* The name of the button, the text on screen from md (label in name), for a screen reader only below. */}
          <span className="sr-only md:not-sr-only md:inline text-[13px] truncate">
            Search members and pages…
          </span>
          <kbd
            aria-hidden
            className="hidden md:inline-flex ml-auto items-center gap-0.5 h-5 px-1.5 rounded-md border border-line bg-surface text-[10px] font-medium text-ink-faint font-sans"
          >
            ⌘K
          </kbd>
        </button>

        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          <div
            className="hidden sm:flex items-center gap-2 h-9 px-3 rounded-xl text-xs font-medium text-ink-muted select-none"
            aria-live="polite"
          >
            <span
              className={clsx(
                'h-2 w-2 rounded-full transition-colors',
                saving ? 'bg-amber-400 animate-pulse' : 'bg-success',
              )}
            />
            {saving ? 'Saving…' : 'Saved'}
          </div>

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title="Theme"
            className={iconBtn}
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          <UserMenu className="ml-1" />
        </div>
      </div>
    </header>
  );
}
export default Topbar;
