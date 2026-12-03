import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/** The rules of WCAG 2.0, 2.1 and 2.2 at levels A and AA: the target of ACCESSIBILITY.md. */
export const WCAG_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** Each theme of the apps, as the system asks for it: the apps start from it when nothing is saved. */
export const THEMES = ['light', 'dark'] as const;

/**
 * The page has finished loading: a heading is there and nothing is waiting (no splash, no pulsing
 * placeholder). The tests run with reduced motion, so nothing is half way through a fade either: axe reads the colours
 * the page settles on.
 */
export async function settled(page: Page): Promise<void> {
  await expect(page.getByRole('heading').first()).toBeVisible();
  await expect(page.locator('[aria-busy="true"], .animate-pulse')).toHaveCount(0);
}

/**
 * Runs axe on the page as it is, with every rule of WCAG A and AA and nothing left out, and records one line per
 * violation: the rule, the element and what is wrong. A soft expectation, so one run lists the violations of every page.
 */
export async function checkPage(page: Page, where: string): Promise<void> {
  await settled(page);
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_AA).analyze();
  const found = violations.flatMap((v) =>
    v.nodes.map((n) => `${v.id} ${n.target.join(' ')}: ${(n.failureSummary ?? '').replaceAll('\n', ' ')}`),
  );
  expect.soft(found, where).toEqual([]);
}
