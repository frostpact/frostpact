import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import clsx from 'clsx';
import { CornerDownLeft, FileText, Search, UserRound, type LucideIcon } from 'lucide-react';
import type { MemberStatus } from '@api/admin';
import { useMembers } from '@admin/api/queries';
import { MEMBER_STATUS_LABEL } from '@admin/domain/labels';
import { useScope } from '@admin/lib/scope';
import { isOpen, ROUTES, to } from '@admin/routes';
import { useUi } from '@admin/store/ui';
import { useDebounced } from '@shared/lib/useDebounced';

type Group = 'Members' | 'Pages';
interface Item {
  id: string;
  group: Group;
  label: string;
  sub: string;
  icon: LucideIcon;
  to: string;
}

/** Members first, then those waiting, those who left and the rejected. */
const STATUS_ORDER: Record<MemberStatus, number> = { approved: 0, pending: 1, left: 2, rejected: 3 };

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const kbd =
  'inline-flex items-center justify-center h-5 min-w-[20px] px-1 rounded-md border border-line bg-surface font-sans';

/**
 * ⌘K / Ctrl+K: the members in scope (nickname, Discord name, Player ID, from 2 characters) and the pages of this
 * release. Events and gift codes join the search when their pages are released.
 */
export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen);
  const setPalette = useUi((s) => s.setPalette);
  const { me, admin, alliance } = useScope();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const search = useDebounced(q.trim(), 200);
  const found = useMembers({ status: 'any', q: search }, { enabled: open && search.length >= 2 });

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette(!useUi.getState().paletteOpen);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPalette]);

  const members = search.length >= 2 ? (found.data?.rows ?? []) : [];
  const items = useMemo<Item[]>(() => {
    const t = norm(q.trim());
    const people: Item[] = [...members]
      .sort((a, b) => STATUS_ORDER[a.member.status] - STATUS_ORDER[b.member.status])
      .slice(0, 6)
      .map((r) => ({
        id: `m-${r.member.id}`,
        group: 'Members',
        label: r.nickname,
        sub: [
          r.main ? `Player ID ${r.main.fid}` : null,
          r.member.rank,
          admin ? `[${alliance(r.member.allianceId)?.tag ?? '?'}]` : null,
          r.member.status !== 'approved' ? MEMBER_STATUS_LABEL[r.member.status] : null,
        ]
          .filter(Boolean)
          .join(' · '),
        icon: UserRound,
        to: to('/members/:id', { id: r.member.id }),
      }));
    const pages: Item[] = ROUTES.filter((r) => r.nav && !r.path.includes(':') && isOpen(r.path, me))
      .filter((r) => !t || norm(r.title).includes(t))
      .map((r) => ({ id: r.path, group: 'Pages', label: r.title, sub: 'Page', icon: FileText, to: r.path }));
    return [...people, ...pages];
  }, [q, admin, me, members, alliance]);

  useEffect(() => {
    setActive(0);
  }, [q]);
  useEffect(() => {
    if (!open) {
      setQ('');
      return;
    }
    const id = window.setTimeout(() => inputRef.current?.focus(), 30);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.clearTimeout(id);
      document.body.style.overflow = prev;
    };
  }, [open]);

  const go = (it: Item) => {
    setPalette(false);
    navigate(it.to);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (items.length ? (a + 1) % items.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (items.length ? (a - 1 + items.length) % items.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const it = items[active];
      if (it) go(it);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setPalette(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-[80] flex items-start justify-center px-4 pt-[max(12vh,env(safe-area-inset-top))]"
          role="dialog"
          aria-modal="true"
          aria-label="Quick search"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="absolute inset-0 bg-primary-900/40 backdrop-blur-sm"
            onClick={() => setPalette(false)}
            aria-hidden="true"
          />
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="relative w-full max-w-xl rounded-2xl border border-line bg-surface shadow-pop overflow-hidden"
          >
            <div className="flex items-center gap-3 px-4 h-14 border-b border-line">
              <Search className="h-4 w-4 text-ink-faint shrink-0" />
              <input
                ref={inputRef}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={onKey}
                placeholder="Search members and pages…"
                aria-label="Search"
                className="flex-1 min-w-0 h-full bg-transparent text-base sm:text-sm text-ink placeholder:text-ink-faint focus:outline-none"
                autoComplete="off"
                spellCheck={false}
              />
              <kbd className="hidden sm:inline-flex items-center h-5 px-1.5 rounded-md border border-line bg-surface-muted text-[10px] font-medium text-ink-faint font-sans">
                esc
              </kbd>
              <button
                type="button"
                onClick={() => setPalette(false)}
                className="sm:hidden text-[13px] font-medium text-ink-muted px-1"
              >
                Cancel
              </button>
            </div>
            <div className="max-h-[52vh] overflow-y-auto py-2 px-2">
              {items.length === 0 && (
                <div className="px-4 py-10 text-center">
                  <div className="text-sm font-medium text-ink">No results for “{q}”</div>
                  <div className="text-xs text-ink-muted mt-1">
                    Try a nickname, a Player ID or the name of a page.
                  </div>
                </div>
              )}
              {items.map((it, i) => {
                const Icon = it.icon;
                return (
                  <div key={it.id}>
                    {items[i - 1]?.group !== it.group && (
                      <div className="px-2 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
                        {it.group}
                      </div>
                    )}
                    <button
                      type="button"
                      onMouseEnter={() => setActive(i)}
                      onClick={() => go(it)}
                      className={clsx(
                        'w-full flex items-center gap-3 px-2 h-12 sm:h-11 rounded-xl text-left transition-colors',
                        i === active ? 'bg-primary-50 text-primary' : 'text-ink hover:bg-surface-muted',
                      )}
                    >
                      <span className="h-8 w-8 shrink-0 rounded-lg flex items-center justify-center bg-surface-muted text-ink-muted">
                        <Icon className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px] font-medium truncate">{it.label}</span>
                        <span className="block text-[11px] text-ink-muted truncate">{it.sub}</span>
                      </span>
                      {i === active && <CornerDownLeft className="h-3.5 w-3.5 text-ink-faint shrink-0" />}
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="hidden sm:flex items-center gap-4 px-4 h-10 border-t border-line bg-surface-muted/50 text-[11px] text-ink-muted">
              <span className="flex items-center gap-1">
                <kbd className={kbd}>↑</kbd>
                <kbd className={kbd}>↓</kbd> navigate
              </span>
              <span className="flex items-center gap-1">
                <kbd className={kbd}>↵</kbd> open
              </span>
              <span className="flex items-center gap-1">
                <kbd className={clsx(kbd, 'px-1.5')}>esc</kbd> close
              </span>
              <span className="ml-auto">
                {items.length} {items.length === 1 ? 'result' : 'results'}
              </span>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
export default CommandPalette;
