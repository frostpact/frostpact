import type { Page } from '@playwright/test';
import type { EventDetail, EventsList } from '@api/admin';
import { checkPage, THEMES } from './axe';
import { expect, memberPath, signIn, test } from './fixtures';

/**
 * The pages of the panel, signed in as the Admin of the seed (who sees every page): the lists, the detail of a member,
 * the forms with steps, the calendar, the answers of an occurrence, the matrix of the attendance, the gift codes, the
 * settings and the Admins' pages. In groups: each page load opens the stream again, 10 a minute per session.
 */
async function panelPages(page: Page): Promise<string[][]> {
  const { events } = (await (await page.request.get('/api/admin/events')).json()) as EventsList;
  const bear = events.find((i) => i.event.name === 'Bear Trap 1');
  if (!bear) throw new Error('the seed has no Bear Trap 1');
  const detail = (await (await page.request.get(`/api/admin/events/${bear.event.id}`)).json()) as EventDetail;
  const last = detail.recent[0]?.occurrence.id;
  return [
    [
      '/admin/overview',
      '/admin/members',
      await memberPath(page, '300000000000000001'),
      '/admin/members/add',
      '/admin/diplomats',
      '/admin/requests',
      '/admin/settings',
    ],
    [
      '/admin/events',
      '/admin/events?view=week',
      `/admin/events/${bear.event.id}`,
      `/admin/events/${bear.event.id}/edit`,
      `/admin/events/${bear.event.id}/occurrences/${last}`,
      '/admin/attendance',
      '/admin/activity',
    ],
    [
      '/admin/gift-codes',
      '/admin/gift-codes/FROST2611',
      '/admin/donations',
      '/admin/donations/settings',
      '/admin/alliances',
      '/admin/portal-channels',
    ],
    ['/admin/settings/ai', '/admin/ai-usage'],
  ];
}

for (const theme of THEMES) {
  test.describe(`the panel in the ${theme} theme passes the WCAG A and AA checks of axe`, () => {
    test.use({ colorScheme: theme, reducedMotion: 'reduce' });

    test('on Sign in', async ({ page, consoleErrors }) => {
      await page.goto('/admin/login');
      await checkPage(page, 'Sign in');
      expect(consoleErrors).toEqual([]);
    });

    for (const group of [0, 1, 2, 3]) {
      test(`on the pages of group ${group + 1}`, async ({ page, consoleErrors }) => {
        test.setTimeout(60_000);
        await signIn(page, 'root');
        for (const path of (await panelPages(page))[group]!) {
          await page.goto(path);
          await checkPage(page, path);
        }
        expect(consoleErrors).toEqual([]);
      });
    }
  });
}
