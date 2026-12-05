import type { Page } from '@playwright/test';
import { discordSent, expect, resetSeed, signInToChat, test } from './fixtures';

resetSeed();

const posts = (page: Page) => page.getByRole('list', { name: 'Posts' });

/** Sasha signs in and opens a forum of the Chat by its row (the icon names it "Forum" or "Media channel"). */
async function openForum(page: Page, name: string): Promise<void> {
  await signInToChat(page);
  await page.getByRole('link', { name: new RegExp(`^(Forum|Media channel) ${name}`) }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}

test('Sasha opens a forum from the Chat, searches it, filters it by tag and reads a post she cannot answer', async ({
  page,
  consoleErrors,
}) => {
  await openForum(page, 'guides');
  await page.getByText('Guidelines').click();
  await expect(page.getByText('The guides of the alliance.', { exact: false })).toBeVisible();
  // The pinned post on top, then the others by activity.
  await expect(posts(page).getByRole('link')).toHaveText([
    /Bear Trap/,
    /Hero Skill List/,
    /Battle Mechanics/,
  ]);

  const search = page.getByRole('searchbox', { name: 'Search posts' });
  await search.fill('hero');
  await expect(posts(page).getByRole('link')).toHaveText([/Hero Skill List/]);
  await search.fill('no such guide');
  await expect(page.getByRole('status').filter({ hasText: 'No posts match.' })).toBeVisible();
  await search.fill('');

  await page.getByRole('group', { name: 'Tags' }).getByRole('button', { name: 'Events' }).click();
  await expect(posts(page).getByRole('link')).toHaveText([/Bear Trap/]);
  await posts(page)
    .getByRole('link', { name: /Bear Trap/ })
    .click();

  await expect(page.getByRole('heading', { name: 'Bear Trap' })).toBeVisible();
  await expect(page.getByText('Bring your best heroes.')).toBeVisible();
  // Read only for the members: no box to write in.
  await expect(page.getByText("You can't write in this channel.")).toBeVisible();
  await expect(page.getByRole('combobox')).toHaveCount(0);
  await page.getByRole('link', { name: 'Back to the forum' }).click();
  await expect(page.getByRole('heading', { name: 'guides', exact: true })).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test('Sasha answers in a post of a forum where the members write, and Discord gets it in the post', async ({
  page,
  request,
}) => {
  await openForum(page, 'help');
  await posts(page)
    .getByRole('link', { name: /Joining a rally/ })
    .click();
  await page.getByRole('combobox', { name: 'Joining a rally' }).fill('Tap the flag on the map');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect
    .poll(async () => (await discordSent(request, 'Joining a rally')).map((m) => [m.username, m.content]))
    .toEqual([['Sasha · portal', 'Tap the flag on the map']]);
});

test('a closed post loads its older messages when it is opened', async ({ page }) => {
  await openForum(page, 'guides');
  const battle = posts(page).getByRole('link', { name: /Battle Mechanics/ });
  await expect(battle.getByRole('img', { name: 'Closed' })).toBeVisible();
  await battle.click();
  await expect(page.getByText('How a battle works.')).toBeVisible();
  await expect(page.getByText('Then heroes.')).toBeVisible();
});

test('a media channel shows its posts as a gallery with their picture, and offers only the order', async ({
  page,
}) => {
  await openForum(page, 'screenshots');
  const card = posts(page).getByRole('link', { name: /Trap map/ });
  await expect(card.locator('img')).toHaveAttribute('src', /^\/media\/a\//);
  await expect
    .poll(() => card.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Sort and view' }).click();
  const sheet = page.getByRole('dialog', { name: 'Sort and view' });
  await expect(sheet.getByRole('group', { name: 'Sort by' })).toBeVisible();
  await expect(sheet.getByRole('group', { name: 'View' })).toHaveCount(0);
});

test('the view chosen for a forum stays after a reload', async ({ page }) => {
  await openForum(page, 'guides');
  await page.getByRole('button', { name: 'Sort and view' }).click();
  await page.getByRole('radio', { name: 'Gallery' }).check();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Sort and view' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'guides', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sort and view' }).click();
  await expect(page.getByRole('radio', { name: 'Gallery' })).toBeChecked();
});

test('a failed next page of a forum shows an error, and Load more retries it', async ({ page }) => {
  // The end of the list asks for the next page by itself: the page keeps failing until the story lets it through.
  let failing = true;
  await page.route(/\/api\/portal\/forums\/[^/]+\/posts(\?.*)?$/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('cursor') === null) {
      const real = await route.fetch();
      const body = (await real.json()) as Record<string, unknown>;
      await route.fulfill({ response: real, json: { ...body, nextCursor: 'next' } });
    } else if (failing) {
      await route.fulfill({ status: 500, json: { error: 'internal' } });
    } else {
      await route.fulfill({ json: { posts: [], pinned: null, nextCursor: null } });
    }
  });
  await openForum(page, 'guides');
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
  await expect(posts(page).getByRole('link')).toHaveText([
    /Bear Trap/,
    /Hero Skill List/,
    /Battle Mechanics/,
  ]);
  failing = false;
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  await expect(posts(page).getByRole('link')).toHaveCount(3);
});
