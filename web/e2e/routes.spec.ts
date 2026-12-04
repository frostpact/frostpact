import { expect, memberPath, signIn, test } from './fixtures';
import type { Page } from '@playwright/test';
import type { EventDetail, EventsList } from '@api/admin';

/** Every page of this release (web/src/admin/routes.ts), signed in as each kind of staff, without console errors. */
const PAGES = [
  { path: '/admin/overview', heading: /^Good (morning|afternoon|evening),/ },
  { path: '/admin/members', heading: 'Members' },
  { path: '/admin/members/add', heading: 'Add member' },
  { path: '/admin/diplomats', heading: 'Diplomats' },
  { path: '/admin/requests', heading: 'Requests' },
  { path: '/admin/settings', heading: 'Settings' },
];

/** The pages of the Bear Trap of the seed, its last ended occurrence and the state event, read from the API. */
async function eventPages(page: Page) {
  const { events } = (await (await page.request.get('/api/admin/events')).json()) as EventsList;
  const bear = events.find((i) => i.event.name === 'Bear Trap 1');
  const svs = events.find((i) => i.event.name === 'SvS');
  if (!bear || !svs) throw new Error('the seed has no Bear Trap 1 or SvS');
  const detail = (await (await page.request.get(`/api/admin/events/${bear.event.id}`)).json()) as EventDetail;
  const last = detail.recent[0]?.occurrence.id;
  return [
    { path: '/admin/events', heading: 'Events' },
    { path: '/admin/events?view=week', heading: 'Events' },
    { path: '/admin/events/new', heading: 'New event' },
    { path: '/admin/attendance', heading: 'Attendance' },
    { path: `/admin/events/${bear.event.id}`, heading: 'Bear Trap 1' },
    { path: `/admin/events/${bear.event.id}/edit`, heading: 'Edit event' },
    { path: `/admin/events/${bear.event.id}/occurrences/${last}`, heading: 'Answers' },
    { path: `/admin/events/${svs.event.id}`, heading: 'SvS' },
  ];
}

/** The pages of gift codes, Activity and, for the Admin, Donations and Alliances. */
const STAFF_PAGES = [
  { path: '/admin/gift-codes', heading: 'Gift codes' },
  { path: '/admin/gift-codes/FROST2611', heading: 'FROST2611' },
  { path: '/admin/activity', heading: 'Activity' },
];
const ADMIN_PAGES = [
  { path: '/admin/donations', heading: 'Donations' },
  { path: '/admin/donations/settings', heading: 'Donation settings' },
  { path: '/admin/alliances', heading: 'Alliances' },
  { path: '/admin/settings/ai', heading: 'AI settings' },
  { path: '/admin/ai-usage', heading: 'AI usage' },
];

// Each page load opens the stream again: 10 a minute per session, so each group of pages has its own.
for (const persona of ['root', 'vik', 'dax'] as const) {
  test(`every page opens for ${persona}`, async ({ page, consoleErrors }) => {
    await signIn(page, persona);
    const frosty = { path: await memberPath(page, '300000000000000001'), heading: 'FrostyChief' };
    for (const p of [...PAGES.slice(0, 2), frosty, ...PAGES.slice(2)]) {
      await page.goto(p.path);
      await expect(page.getByRole('heading', { name: p.heading }).first(), p.path).toBeVisible();
    }
    await page.goto('/admin/somewhere-else');
    await expect(page).toHaveURL(/\/admin\/overview$/);
    expect(consoleErrors).toEqual([]);
  });

  test(`the pages of the gift codes, Activity and the Admins' open for ${persona}`, async ({
    page,
    consoleErrors,
  }) => {
    await signIn(page, persona);
    for (const p of STAFF_PAGES) {
      await page.goto(p.path);
      await expect(page.getByRole('heading', { name: p.heading }).first(), p.path).toBeVisible();
    }
    for (const p of ADMIN_PAGES) {
      await page.goto(p.path);
      // An R4/R5 on a page of the Admins goes back to the Overview.
      if (persona === 'root')
        await expect(page.getByRole('heading', { name: p.heading }).first(), p.path).toBeVisible();
      else await expect(page).toHaveURL(/\/admin\/overview$/);
    }
    expect(consoleErrors).toEqual([]);
  });

  test(`the pages of an event open for ${persona}`, async ({ page, consoleErrors }) => {
    await signIn(page, persona);
    for (const p of await eventPages(page)) {
      await page.goto(p.path);
      await expect(page.getByRole('heading', { name: p.heading }).first(), p.path).toBeVisible();
    }
    expect(consoleErrors).toEqual([]);
  });
}

test('Sign in opens without a session and without console errors', async ({ page, consoleErrors }) => {
  await page.goto('/admin/login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect(consoleErrors).toEqual([]);
});
