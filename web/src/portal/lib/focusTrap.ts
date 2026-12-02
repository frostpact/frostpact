import { useEffect, type RefObject } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Where Tab goes inside an overlay: from the last control (or from the overlay itself) to the first, with Shift from the
 * first (or the overlay) to the last; null lets the browser move between the others.
 */
export function wrapFocus<T>(items: readonly T[], active: T | null, backwards: boolean): T | null {
  if (items.length === 0) return null;
  const at = active === null ? -1 : items.indexOf(active);
  if (backwards) return at <= 0 ? items[items.length - 1]! : null;
  return at === -1 || at === items.length - 1 ? items[0]! : null;
}

/** Tab and Shift+Tab stay inside `ref` while it is on screen (a dialog with aria-modal). */
export function useFocusTrap(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const root = ref.current;
      if (e.key !== 'Tab' || root === null) return;
      const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const focused = document.activeElement;
      const active =
        focused instanceof HTMLElement && focused !== root && root.contains(focused) ? focused : null;
      // An overlay without controls keeps the focus on itself.
      const target = items.length === 0 ? root : wrapFocus(items, active, e.shiftKey);
      if (target === null) return;
      e.preventDefault();
      target.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [ref]);
}
