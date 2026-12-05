import type { Page } from '@playwright/test';
import { expect, resetSeed, signInToChat, test } from './fixtures';

resetSeed();

const posts = (page: Page) => page.getByRole('list', { name: 'Posts' });

async function openForum(page: Page, name: string) {
  await signInToChat(page);
  await page.getByRole('link', { name: new RegExp(`^(Forum|Media channel) ${name}`) }).click();
}

test('Sasha writes a new post in a forum where the members make posts, and it opens as a conversation', async ({
  page,
}) => {
  await openForum(page, 'help');
  await page.getByRole('link', { name: 'New post' }).click();
  await page.getByLabel('Title').fill('Joining the trap');
  await page.getByLabel('Text').fill('Where do we meet?\n\nAt the trap, at 20:00.');
  await expect(page.getByText('Goes to Discord as 1 message.')).toBeVisible();
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Joining the trap' })).toBeVisible();
  await expect(page.getByText('At the trap, at 20:00.')).toBeVisible();
  await page.getByRole('link', { name: 'Back to the forum' }).click();
  await expect(posts(page).getByRole('link', { name: /Joining the trap/ })).toBeVisible();
});

test('the draft of a new post stays in the browser after a reload, until it is discarded', async ({
  page,
}) => {
  await openForum(page, 'help');
  await page.getByRole('link', { name: 'New post' }).click();
  await page.getByLabel('Title').fill('Half written');
  await page.reload();
  await expect(page.getByLabel('Title')).toHaveValue('Half written');
  await page.getByRole('button', { name: 'Discard draft' }).click();
  await expect(page.getByLabel('Title')).toHaveValue('');
});

test('a forum where the members only read offers no New post', async ({ page }) => {
  await openForum(page, 'guides');
  await expect(page.getByRole('heading', { name: 'guides' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'New post' })).toHaveCount(0);
});

test('Sasha, R4, pins, locks and deletes a post of a forum the R4 moderate', async ({ page, request }) => {
  expect((await request.post('/auth/test/set-rank?nickname=Sasha&rank=R4')).status()).toBe(204);
  await openForum(page, 'help');
  await posts(page)
    .getByRole('link', { name: /Joining a rally/ })
    .click();
  await page.getByRole('button', { name: 'Post options' }).click();
  await page.getByRole('button', { name: 'Pin post' }).click();
  await expect(page.getByRole('img', { name: 'Pinned' })).toBeVisible();
  await page.getByRole('button', { name: 'Post options' }).click();
  await page.getByRole('button', { name: 'Lock post' }).click();
  await expect(page.getByText('This post is locked.')).toBeVisible();
  await page.getByRole('button', { name: 'Post options' }).click();
  await page.getByRole('button', { name: 'Delete post' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(posts(page).getByRole('link', { name: /Joining a rally/ })).toHaveCount(0);
});

test('a refusal of the server on a post action is shown', async ({ page, request }) => {
  expect((await request.post('/auth/test/set-rank?nickname=Sasha&rank=R4')).status()).toBe(204);
  await openForum(page, 'help');
  await posts(page)
    .getByRole('link', { name: /Joining a rally/ })
    .click();
  await page.route('**/api/portal/forums/*/posts/*', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({
          status: 422,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'rejected', message: 'Discord refused this change.', key: 'forums.refused' },
          }),
        })
      : route.continue(),
  );
  await page.getByRole('button', { name: 'Post options' }).click();
  await page.getByRole('button', { name: 'Pin post' }).click();
  await expect(page.getByText('Discord refused this change.')).toBeVisible();
});

test('Sasha follows a post and a forum from their menus', async ({ page }) => {
  await openForum(page, 'help');
  await page.getByRole('button', { name: 'Notifications' }).click();
  await page.getByRole('button', { name: 'Follow new posts' }).click();
  await page.getByRole('button', { name: 'Notifications' }).click();
  await expect(page.getByRole('button', { name: 'Stop following new posts' })).toBeVisible();
  await page.keyboard.press('Escape');
  await posts(page)
    .getByRole('link', { name: /Joining a rally/ })
    .click();
  await page.getByRole('button', { name: 'Post options' }).click();
  await page.getByRole('button', { name: 'Follow post' }).click();
  await expect(page.getByRole('img', { name: 'Following' })).toBeVisible();
});
