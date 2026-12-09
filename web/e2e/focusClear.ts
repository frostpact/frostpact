import { expect, type Page } from '@playwright/test';

/** The bar at the top of an app: its header outside the content (the headers of the pages are inside main). */
const TOP_BAR = 'header:not(main header)';
const FOCUSABLE = 'main :is(a[href], button:not(:disabled), select, input, textarea, [tabindex="0"])';

/**
 * Focus not obscured (WCAG 2.4.11). A scroll leaves a control of the page right under a bar (its whole box under the
 * bottom bar, or its top under the top bar), with the focus on the control next to it; the key (Tab for the bottom,
 * Shift+Tab for the top) moves the focus to it, and the browser must bring it clear of the bar.
 */
export async function expectFocusClearOf(
  page: Page,
  edge: 'top' | 'bottom',
  bottomBar: string,
): Promise<void> {
  await page.evaluate(
    ({ edge, focusable }) => {
      const all = [...document.querySelectorAll<HTMLElement>(focusable)].filter(
        (el) => el.getBoundingClientRect().height > 0,
      );
      const docTop = (el: HTMLElement) => el.getBoundingClientRect().top + scrollY;
      const docBottom = (el: HTMLElement) => el.getBoundingClientRect().bottom + scrollY;
      const most = document.documentElement.scrollHeight - innerHeight;
      // The scroll that leaves the control 4 px inside the edge of the screen, under the bar.
      const scrollFor = (el: HTMLElement) =>
        edge === 'bottom' ? docBottom(el) - innerHeight + 4 : docTop(el) - 4;
      const i = all.findIndex(
        (el, at) =>
          (edge === 'bottom' ? at >= 1 : at < all.length - 1) && scrollFor(el) > 0 && scrollFor(el) <= most,
      );
      if (i < 0) throw new Error('the page is too short for a control to scroll under the bar');
      const target = all[i]!;
      window.scrollTo(0, scrollFor(target));
      all[edge === 'bottom' ? i - 1 : i + 1]!.focus({ preventScroll: true });
      target.setAttribute('data-focus-target', '');
    },
    { edge, focusable: FOCUSABLE },
  );
  const target = page.locator('[data-focus-target]');
  // The set-up: the control is under the bar before the key.
  const before = await boxes(page, edge, bottomBar);
  expect(
    edge === 'bottom' ? before.target.bottom > before.bar.top : before.target.top < before.bar.bottom,
  ).toBe(true);
  await page.keyboard.press(edge === 'bottom' ? 'Tab' : 'Shift+Tab');
  await expect(target).toBeFocused();
  const after = await boxes(page, edge, bottomBar);
  // The browser scrolls by whole pixels and a control can sit at a fraction of one: less than a pixel under the bar
  // is that rounding, not a hidden control.
  if (edge === 'bottom') expect(after.target.bottom).toBeLessThan(after.bar.top + 1);
  else expect(after.target.top).toBeGreaterThan(after.bar.bottom - 1);
}

/** The boxes of the marked control and of the bar, on screen. */
function boxes(page: Page, edge: 'top' | 'bottom', bottomBar: string) {
  return page.evaluate(
    ({ selector }) => {
      const r = (el: Element) => {
        const b = el.getBoundingClientRect();
        return { top: b.top, bottom: b.bottom };
      };
      return {
        target: r(document.querySelector('[data-focus-target]')!),
        bar: r(document.querySelector(selector)!),
      };
    },
    { selector: edge === 'top' ? TOP_BAR : bottomBar },
  );
}
