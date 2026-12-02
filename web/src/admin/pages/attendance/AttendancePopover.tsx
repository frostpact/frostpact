import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';

/**
 * Small popover anchored to an element (a matrix cell or a column header). Rendered in a portal so the page
 * transform and the matrix scroll container do not clip it. Closes on outside click, Esc, scroll and resize.
 * Elements marked with data-att-trigger do not count as "outside": their own click toggles the popover.
 */
export interface AttendancePopoverProps {
  anchor: HTMLElement;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  label: string;
}

export function AttendancePopover({ anchor, onClose, children, width = 280, label }: AttendancePopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const h = ref.current?.offsetHeight ?? 200;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = Math.min(width, vw - 16);
    const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, vw - w - 8));
    const below = r.bottom + 6;
    const top =
      below + h > vh - 8 && r.top - h - 6 > 8 ? r.top - h - 6 : Math.min(below, Math.max(8, vh - h - 8));
    setPos({ left, top });
  }, [anchor, width]);

  useEffect(() => {
    const first = ref.current?.querySelector<HTMLElement>('button:not([disabled]), a[href]');
    first?.focus({ preventScroll: true });
    const down = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t || ref.current?.contains(t) || t.closest('[data-att-trigger]')) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        anchor.focus({ preventScroll: true });
      }
    };
    const scroll = (e: Event) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      onClose();
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [anchor, onClose]);

  return createPortal(
    <motion.div
      ref={ref}
      role="dialog"
      aria-label={label}
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.14 }}
      style={{
        position: 'fixed',
        left: pos?.left ?? -9999,
        top: pos?.top ?? -9999,
        width: `min(${width}px, calc(100vw - 16px))`,
      }}
      className="z-[100] rounded-2xl border border-line bg-surface p-3.5 text-ink shadow-pop"
    >
      {children}
    </motion.div>,
    document.body,
  );
}

/** One tooltip for the whole matrix (cells use data-tip): avoids one portal per cell on a 40 x 40 grid. */
export interface HoverTip {
  x: number;
  y: number;
  label: string;
}
export function AttendanceHoverTip({ bind }: { bind: { current: ((t: HoverTip | null) => void) | null } }) {
  const [tip, setTip] = useState<HoverTip | null>(null);
  useEffect(() => {
    bind.current = setTip;
    return () => {
      bind.current = null;
    };
  }, [bind]);
  if (!tip) return null;
  return createPortal(
    <div
      role="tooltip"
      style={{ position: 'fixed', left: tip.x, top: tip.y - 8, transform: 'translate(-50%, -100%)' }}
      className="z-[110] pointer-events-none max-w-[300px] whitespace-nowrap rounded-lg bg-primary-900 px-2 py-1 text-xs text-white shadow-pop"
    >
      {tip.label}
    </div>,
    document.body,
  );
}
