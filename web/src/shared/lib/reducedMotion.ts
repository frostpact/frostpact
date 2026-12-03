import { MotionGlobalConfig } from 'framer-motion';

const QUERY = '(prefers-reduced-motion: reduce)';

/** Whether the system asks for reduced motion now; false where there is no window (the tests in Node). */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia(QUERY).matches;
}

/**
 * The animations of framer-motion follow the reduced motion setting of the system, also when it changes: with it they
 * jump to their end. The CSS animations and transitions stop in index.css. Each app calls it once, before it renders;
 * only the small global object of framer-motion comes with it, not the animations.
 */
export function followReducedMotion(win: Pick<Window, 'matchMedia'> = window): void {
  const query = win.matchMedia(QUERY);
  MotionGlobalConfig.skipAnimations = query.matches;
  query.addEventListener('change', (e) => {
    MotionGlobalConfig.skipAnimations = e.matches;
  });
}
