import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, describe, expect, it } from 'vitest';
import { followReducedMotion, prefersReducedMotion } from '@shared/lib/reducedMotion';

const QUERY = '(prefers-reduced-motion: reduce)';

/** A window whose reduced motion setting the test sets and then changes, as the system would. */
function systemWith(matches: boolean) {
  const listeners: ((e: { matches: boolean }) => void)[] = [];
  const query = {
    matches,
    addEventListener: (type: string, listener: (e: { matches: boolean }) => void) => {
      expect(type).toBe('change');
      listeners.push(listener);
    },
  };
  const asked: string[] = [];
  const win = {
    matchMedia: (q: string) => {
      asked.push(q);
      return query as unknown as MediaQueryList;
    },
  };
  const change = (to: boolean) => {
    query.matches = to;
    for (const l of listeners) l({ matches: to });
  };
  return { win, change, asked };
}

describe('the reduced motion setting of the system', () => {
  afterEach(() => {
    MotionGlobalConfig.skipAnimations = false;
  });

  it('makes every animation of framer-motion jump to its end, and follows a change of the setting', () => {
    const system = systemWith(true);
    followReducedMotion(system.win);
    expect(system.asked).toEqual([QUERY]);
    expect(MotionGlobalConfig.skipAnimations).toBe(true);
    system.change(false);
    expect(MotionGlobalConfig.skipAnimations).toBe(false);
    system.change(true);
    expect(MotionGlobalConfig.skipAnimations).toBe(true);
  });

  it('leaves the animations alone without the setting', () => {
    followReducedMotion(systemWith(false).win);
    expect(MotionGlobalConfig.skipAnimations).toBe(false);
  });

  it('is off where there is no window (the tests in Node)', () => {
    expect(prefersReducedMotion()).toBe(false);
  });
});
