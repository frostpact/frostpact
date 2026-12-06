import type { Page } from '@playwright/test';
import { checkPage, THEMES } from '../axe';
import { expect, signInToChat, test } from './fixtures';

async function openForum(page: Page, name: string) {
  await page.getByRole('link', { name: new RegExp(`^(Forum|Media channel) ${name}`) }).click();
}

/** The two writing stories that run axe on their new states, in both themes; the phone and the desktop projects each run them. */
export function describeWritingStories(): void {
  for (const theme of THEMES) {
    test.describe(`the writing help in the ${theme} theme`, () => {
      test.use({ colorScheme: theme, reducedMotion: 'reduce' });

      test('Help me write fills the form with the title given, and the post goes with the draft', async ({
        page,
      }) => {
        await signInToChat(page);
        await openForum(page, 'help');
        await page.getByRole('link', { name: 'New post' }).click();
        // The title already in the form goes to the assistant, which keeps it.
        await page.getByLabel('Title').fill('Rally tips');
        await page.getByRole('button', { name: 'Help me write' }).click();
        await page.getByLabel('Notes for the assistant').fill('Join every rally, be there at 12:00 UTC.');
        await checkPage(page, 'Help me write');
        await page.getByRole('button', { name: 'Write draft' }).click();
        await expect(page.getByRole('status').filter({ hasText: 'The draft is in the form' })).toBeVisible();
        await expect(page.getByLabel('Title')).toHaveValue('Rally tips');
        await expect(page.getByRole('heading', { name: 'Questions from the assistant' })).toBeVisible();
        await expect(page.getByText('At what time does it start?')).toBeVisible();
        await page.getByRole('button', { name: 'Post', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Rally tips', level: 1 })).toBeVisible();
        await expect(
          page.getByRole('log').getByText('Join every rally, be there at 12:00 UTC.'),
        ).toBeVisible();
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
        await expect(page.getByText('Has images')).toHaveCount(0);
        await checkPage(page, 'Update with AI');
        await page.getByRole('button', { name: 'Save' }).click();
        await expect(page.getByRole('status').filter({ hasText: 'The post is updated.' })).toBeVisible();
        await page.getByRole('button', { name: 'Close' }).click();
        await expect(page.getByText('Trap 2 at 21:00 UTC.')).toBeVisible();
        await page.reload();
        await expect(page.getByText('Trap 2 at 21:00 UTC.')).toBeVisible();
      });
    });
  }
}
