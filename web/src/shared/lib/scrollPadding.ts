import { useLayoutEffect, type RefObject } from 'react';

/**
 * Focus not obscured (WCAG 2.4.11): the page scrolls under a bar fixed or stuck to one of its edges, which would cover
 * a control the browser brings into view (Tab, Shift+Tab, a jump to an anchor). The height of the bar becomes the scroll
 * padding of that edge of the page, so the browser brings the control into the part of the screen the bar leaves
 * free. The height is measured, so it follows the bar: the safe area, a second line, display: none at a breakpoint.
 */
export function useScrollPadding(ref: RefObject<HTMLElement | null>, edge: 'top' | 'bottom'): void {
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    const root = document.documentElement;
    const property = edge === 'top' ? 'scrollPaddingTop' : 'scrollPaddingBottom';
    const update = () => {
      root.style[property] = `${bar.offsetHeight}px`;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(bar, { box: 'border-box' });
    return () => {
      observer.disconnect();
      root.style[property] = '';
    };
  }, [ref, edge]);
}
