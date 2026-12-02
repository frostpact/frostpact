/**
 * Action menu for the members list (row "…" menu and the drawer buttons).
 * Local because the shared Dropdown has no disabled items and no submenus, and it is clipped inside scrolling tables:
 * this one is portalled with fixed positioning, every entry goes through PermissionHint (disabled + reason, never
 * hidden), and an entry with children opens them inline (the "Change rank" submenu).
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import clsx from 'clsx';
import { Check, ChevronDown, type LucideIcon } from 'lucide-react';
import type { Verdict } from '@api/core';
import { PermissionHint } from '@admin/domain';

export interface MenuEntry {
  key: string;
  label: string;
  icon?: LucideIcon;
  /** element shown left of the label instead of the icon (e.g. a RankChip) */
  lead?: ReactNode;
  verdict?: Verdict;
  danger?: boolean;
  /** marks the current value in a choice list */
  current?: boolean;
  dividerBefore?: boolean;
  onSelect?: () => void;
  children?: MenuEntry[];
}

export interface MembersListMenuProps {
  entries: MenuEntry[];
  /** accessible name of the trigger */
  label: string;
  triggerClassName: string;
  trigger: ReactNode;
  /** heading shown on top of the menu */
  heading?: string;
}

const OK: Verdict = { ok: true };
const W = 264;

export function MembersListMenu({
  entries,
  label,
  triggerClassName,
  trigger,
  heading,
}: MembersListMenuProps) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxH: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const place = () => {
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(8, Math.min(r.right - W, vw - W - 8));
    const below = vh - r.bottom - 12;
    const above = r.top - 12;
    if (below >= 300 || below >= above) setPos({ left, top: r.bottom + 6, maxH: Math.max(160, below) });
    else setPos({ left, bottom: vh - r.top + 6, maxH: Math.max(160, above) });
  };
  useLayoutEffect(() => {
    if (open) place();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const inside = (t: EventTarget | null) =>
      t instanceof Node && (menuRef.current?.contains(t) || btnRef.current?.contains(t));
    const onDown = (e: MouseEvent) => {
      if (!inside(e.target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    const onScroll = (e: Event) => {
      if (!inside(e.target)) setOpen(false);
    };
    const onResize = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  const choose = (e: MenuEntry) => {
    if (e.children) {
      setExpanded((x) => (x === e.key ? null : e.key));
      return;
    }
    setOpen(false);
    setExpanded(null);
    e.onSelect?.();
  };

  const item = (e: MenuEntry, nested = false) => {
    const verdict = e.verdict ?? OK;
    const Icon = e.icon;
    const isOpen = expanded === e.key;
    const btn = (
      <button
        type="button"
        role="menuitem"
        aria-haspopup={e.children ? 'true' : undefined}
        aria-expanded={e.children ? isOpen : undefined}
        aria-current={e.current || undefined}
        onClick={() => choose(e)}
        className={clsx(
          'flex items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:bg-surface-muted',
          nested ? 'w-[248px] pl-9' : 'w-[248px]',
          e.danger ? 'text-danger hover:bg-danger/10' : 'text-ink hover:bg-surface-muted',
        )}
      >
        {e.lead ? (
          <span className="mt-px shrink-0">{e.lead}</span>
        ) : Icon ? (
          <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        ) : null}
        <span className="min-w-0 flex-1">
          <span className="block truncate">{e.label}</span>
          {!verdict.ok && (
            <span className="mt-0.5 block whitespace-normal text-[11px] leading-snug text-ink-muted">
              {verdict.reason}
            </span>
          )}
        </span>
        {e.current && <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent-600" aria-label="Current" />}
        {e.children && (
          <ChevronDown
            className={clsx(
              'mt-0.5 h-4 w-4 shrink-0 text-ink-faint transition-transform',
              isOpen && 'rotate-180',
            )}
            aria-hidden
          />
        )}
      </button>
    );
    return (
      <div key={e.key}>
        {e.dividerBefore && <div role="separator" className="my-1 h-px bg-line" />}
        <PermissionHint verdict={verdict}>{btn}</PermissionHint>
        {e.children && isOpen && verdict.ok && (
          <div className="pb-1">{e.children.map((c) => item(c, true))}</div>
        )}
      </div>
    );
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(ev) => {
          ev.stopPropagation();
          setOpen((o) => !o);
          setExpanded(null);
        }}
        className={triggerClassName}
      >
        {trigger}
      </button>
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && pos && (
              <motion.div
                ref={menuRef}
                role="menu"
                aria-label={label}
                initial={{ opacity: 0, y: pos.top !== undefined ? -4 : 4, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.98 }}
                transition={{ duration: 0.14 }}
                onClick={(ev) => ev.stopPropagation()}
                style={{
                  position: 'fixed',
                  left: pos.left,
                  top: pos.top,
                  bottom: pos.bottom,
                  width: W,
                  maxHeight: pos.maxH,
                }}
                className="z-[95] overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-pop"
              >
                {heading && (
                  <div className="truncate px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-faint">
                    {heading}
                  </div>
                )}
                {entries.map((e) => item(e))}
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
}

export default MembersListMenu;
