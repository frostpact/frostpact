import { expectFocusClearOf } from '../focusClear';
import { expect, signInWithLink, test } from './fixtures';

const BOTTOM_BAR = 'nav[aria-label="Main navigation"]';

for (const edge of ['bottom', 'top'] as const) {
  test(`the focused element is not hidden under the ${edge} bar of the portal (WCAG 2.4.11)`, async ({
    page,
    consoleErrors,
  }) => {
    // A short phone: the Profile page is longer than the screen.
    await page.setViewportSize({ width: 412, height: 560 });
    await signInWithLink(page, 'Sasha');
    await page
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('link', { name: 'Profile' })
      .click();
    await expect(page.getByRole('heading', { name: 'Profile', level: 1 })).toBeVisible();
    // The title comes before the profile: until its game accounts are there, the page is too short to scroll.
    await expect(page.getByRole('heading', { name: 'Game accounts', level: 2 })).toBeVisible();
    await expectFocusClearOf(page, edge, BOTTOM_BAR);
    expect(consoleErrors).toEqual([]);
  });
}
