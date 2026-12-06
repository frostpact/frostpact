import type { Page } from '@playwright/test';
import { checkPage } from '../axe';
import { seedPaths } from './a11yPages';
import { expect, resetSeed, signInToChat, test } from './fixtures';

resetSeed();

async function openForum(page: Page, name: string) {
  await page.getByRole('link', { name: new RegExp(`^(Forum|Media channel) ${name}`) }).click();
}

test('Help me write fills the form, and the post goes with the draft', async ({ page }) => {
  await signInToChat(page);
  await openForum(page, 'help');
  await page.getByRole('link', { name: 'New post' }).click();
  await page.getByRole('button', { name: 'Help me write' }).click();
  await page.getByLabel('Notes for the assistant').fill('Join every rally, be there at 12:00 UTC.');
  await checkPage(page, 'Help me write');
  await page.getByRole('button', { name: 'Write draft' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'The draft is in the form' })).toBeVisible();
  await expect(page.getByLabel('Title')).toHaveValue('Bear Trap tips');
  await expect(page.getByRole('heading', { name: 'Questions from the assistant' })).toBeVisible();
  await expect(page.getByText('At what time does it start?')).toBeVisible();
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Bear Trap tips', level: 1 })).toBeVisible();
  await expect(page.getByRole('log').getByText('Join every rally, be there at 12:00 UTC.')).toBeVisible();
});

test('a draft link of Discord that expired says so', async ({ page }) => {
  await signInToChat(page);
  const p = await seedPaths(page);
  await page.goto(`${p.newPost}?draft=00000000-0000-4000-8000-000000000000`);
  await expect(page.getByRole('alert').filter({ hasText: 'This draft expired.' })).toBeVisible();
});

test('Update with AI shows the differences and saves them on an own post', async ({ page }) => {
  await signInToChat(page);
  await openForum(page, 'help');
  await page.getByRole('link', { name: 'New post' }).click();
  await page.getByLabel('Title').fill('Trap times');
  await page.getByLabel('Text').fill('Trap 1 at 12:00 UTC.');
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.getByText('Trap 1 at 12:00 UTC.')).toBeVisible();
  await page.getByRole('button', { name: 'Post options' }).click();
  await page.getByRole('button', { name: 'Update with AI' }).click();
  await page.getByLabel('Notes for the assistant').fill('Trap 2 at 21:00 UTC.');
  await page.getByRole('button', { name: 'Write update' }).click();
  await expect(page.getByRole('heading', { name: /Message 1/ })).toContainText('Changed');
  await expect(page.locator('ins')).toContainText('Trap 2 at 21:00 UTC.');
  await checkPage(page, 'Update with AI');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'The post is updated.' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByText('Trap 2 at 21:00 UTC.')).toBeVisible();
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
