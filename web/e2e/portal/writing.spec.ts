import { expect, resetSeed, signInToChat, test } from './fixtures';
import type { Page } from '@playwright/test';
import { seedPaths } from './a11yPages';
import { describeWritingStories } from './writingStories';

resetSeed();

async function openForum(page: Page, name: string) {
  await page.getByRole('link', { name: new RegExp(`^(Forum|Media channel) ${name}`) }).click();
}

describeWritingStories();

test('a draft link of Discord that expired says so', async ({ page }) => {
  await signInToChat(page);
  const p = await seedPaths(page);
  await page.goto(`${p.newPost}?draft=00000000-0000-4000-8000-000000000000`);
  await expect(page.getByRole('alert').filter({ hasText: 'This draft expired.' })).toBeVisible();
});

test('a moderator gets an update of a post written on Discord to copy', async ({ page, request }) => {
  expect((await request.post('/auth/test/set-rank?nickname=Sasha&rank=R4')).status()).toBe(204);
  await signInToChat(page);
  await openForum(page, 'help');
  await page.getByRole('link', { name: /Joining a rally/ }).click();
  await page.getByRole('button', { name: 'Post options' }).click();
  await page.getByRole('button', { name: 'Update with AI' }).click();
  await page.getByLabel('Notes for the assistant').fill('Rallies start at 20:00.');
  await page.getByRole('button', { name: 'Write update' }).click();
  await expect(page.getByRole('button', { name: 'Copy message 1' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await expect(page.getByText('You can save only your own posts written in the portal')).toBeVisible();
});
