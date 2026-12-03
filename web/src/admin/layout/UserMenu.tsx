import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import clsx from 'clsx';
import { ChevronDown, LogOut, Settings } from 'lucide-react';
import { useSignOut } from '@admin/api/mutations';
import { accountLine } from '@admin/lib/account';
import { roleLine, useScope } from '@admin/lib/scope';
import { avatarColor } from '@shared/lib/colors';
import { initials } from '@shared/lib/format';

/** "Signed in as" in the top bar: initials, name, R4 · ABC or Admin, Settings, Sign out. */
export function UserMenu({ className }: { className?: string }) {
  const { me } = useScope();
  const signOut = useSignOut();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const line = roleLine(me);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className={clsx('relative', className)} ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={clsx(
          'flex items-center gap-2.5 h-10 pl-1 pr-1 md:pr-2 rounded-xl border border-transparent hover:border-line hover:bg-surface-muted transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
          open && 'border-line bg-surface-muted',
        )}
      >
        <span
          className="rounded-full flex items-center justify-center font-bold text-white shrink-0 h-8 w-8 text-[11.5px]"
          style={{ background: avatarColor(me.subject.id) }}
          aria-hidden="true"
        >
          {initials(me.discordName)}
        </span>
        {/* The name of the button is its text (label in name): on screen from md, for a screen reader only below. */}
        <span className="sr-only md:not-sr-only md:block text-left leading-tight">
          <span className="sr-only">Signed in as </span>
          <span className="block text-[13px] font-semibold text-ink">{me.discordName}</span>
          <span className="block text-[11px] text-ink-muted">{line}</span>
        </span>
        <ChevronDown
          className={clsx(
            'hidden md:block h-3.5 w-3.5 text-ink-faint transition-transform duration-200',
            open && 'rotate-180',
          )}
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="absolute right-0 top-full mt-2 z-50 w-64 max-w-[calc(100vw-32px)] rounded-2xl border border-line bg-surface shadow-pop overflow-hidden origin-top-right py-1.5"
          >
            <div className="px-3 pt-1.5 pb-2.5 border-b border-line">
              <span className="block text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
                Signed in as
              </span>
              <span className="mt-1 block text-[13px] font-semibold text-ink truncate">{me.discordName}</span>
              <span className="block text-[11px] text-ink-muted truncate">{accountLine(me, line)}</span>
            </div>
            <div role="menu" aria-label="Account" className="pt-1.5">
              <Link
                to="/settings"
                role="menuitem"
                onClick={() => setOpen(false)}
                className="w-full flex items-center gap-2.5 px-3 h-9 text-[13px] font-medium text-ink hover:bg-surface-muted transition-colors"
              >
                <Settings className="h-4 w-4 text-ink-muted" />
                Settings
              </Link>
              <button
                type="button"
                role="menuitem"
                disabled={signOut.isPending}
                onClick={() => signOut.mutate({})}
                className="w-full flex items-center gap-2.5 px-3 h-9 text-[13px] font-medium text-danger hover:bg-danger/10 transition-colors"
              >
                <LogOut className="h-4 w-4" />
                Sign out
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
export default UserMenu;
