import { expectFocusClearOf } from './focusClear';
import { expect, signIn, test } from './fixtures';

const BOTTOM_BAR = 'nav[aria-label="Quick navigation"]';

// The bottom tabs are there below lg only: on a desktop the top bar alone.
for (const edge of ['bottom', 'top'] as const) {
  test(`the focused element is not hidden under the ${edge} bar of the panel (WCAG 2.4.11)`, async ({
    page,
    consoleErrors,
  }, info) => {
    test.skip(edge === 'bottom' && info.project.name === 'desktop', 'no bottom tabs on a desktop');
    // A short screen: the members list is longer than it.
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 560 });
    await signIn(page, 'root', '/admin/members');
    await expect(page.getByRole('main').getByRole('heading', { name: 'Members' })).toBeVisible();
    // The title comes before the list: until a member of the seed is there, the list can still put its controls among
    // the ones the check picks.
    await expect(
      page.getByRole('main').getByRole('button', { name: 'Sasha' }).filter({ visible: true }).first(),
    ).toBeVisible();
    await expectFocusClearOf(page, edge, BOTTOM_BAR);
    expect(consoleErrors).toEqual([]);
  });
}
