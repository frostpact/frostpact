import type { Page } from '@playwright/test';
import type { MembersPage } from '@api/admin';
import { expect, signIn, test, UUID } from './fixtures';

/** The panel side of the portal: Add member for a player with no Discord, and the card Portal of a member. */
test.beforeEach(async ({ request }) => {
  expect((await request.post('/auth/test/reset')).status()).toBe(204);
});
test.afterEach(async ({ page, request }) => {
  // The reset publishes live events (it unlinks and links the chat channels): a page still open would reload what the
  // reset just deleted, and its 404 would count as a console error of the test.
  await page.close();
  await request.post('/auth/test/reset');
});

test('Add member with no Discord shows the personal link, and the member has a card Portal', async ({
  page,
  consoleErrors,
}) => {
  await signIn(page, 'dax');
  await page.goto('/admin/members/add');
  await page.getByRole('switch', { name: 'This player has no Discord' }).click();
  await expect(page.getByLabel('Discord user')).toHaveCount(0);
  await page.getByLabel('Player ID').fill('411111161');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByText('Found on Whiteout Stats')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Personal link to the portal' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Personal link')).toHaveValue(
    /^http:\/\/localhost:8182\/auth\/link\/[\w-]{43}$/,
  );
  await dialog.getByRole('button', { name: 'Done' }).click();

  // Done leaves for the page of the new member, which has the card Portal.
  await expect(page).toHaveURL(new RegExp(`/admin/members/${UUID.source.slice(1, -1)}$`, 'i'));
  await expect(
    page.getByText('Sign-in to the web portal, for players with or without Discord'),
  ).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test('Silence in the portal: the card says until when, and the chat of Sasha has no box to write in', async ({
  page,
  browser,
  consoleErrors,
}) => {
  await signIn(page, 'dax');
  const res = await page.request.get('/api/admin/members?status=any');
  const { rows } = (await res.json()) as MembersPage;
  const sasha = rows.find((r) => r.nickname === 'Sasha');
  if (!sasha) throw new Error('the seed has no Sasha');
  await page.goto(`/admin/members/${sasha.member.id}`);
  await page.getByRole('button', { name: 'Silence in the portal' }).click();
  const dialog = page.getByRole('dialog', { name: 'Silence in the portal' });
  await dialog.getByLabel('For how long').selectOption('10');
  await dialog.getByLabel('Reason').fill('Too many spoilers');
  await dialog.getByRole('button', { name: 'Silence', exact: true }).click();
  await expect(page.getByText(/Silenced until .*: Too many spoilers/)).toBeVisible();

  // In the portal Sasha reads the channel, but where the box was she reads why she cannot write.
  const context = await browser.newContext({ baseURL: 'http://localhost:8182' });
  const portal = await context.newPage();
  await portal.goto('/auth/test/portal-link?nickname=Sasha');
  await portal.getByRole('button', { name: 'Sign in' }).click();
  await portal.getByRole('link', { name: /# elm-chat/ }).click();
  await expect(portal.getByText(/You can't write until/)).toBeVisible();
  await expect(portal.getByRole('combobox', { name: 'Message #elm-chat' })).toHaveCount(0);

  // The bell counts the silence; its page says why, and reading it clears the count.
  await portal.getByRole('link', { name: 'Back to the channels' }).click();
  const bell = portal.getByRole('link', { name: '1 unread notification' });
  await bell.click();
  await expect(portal.getByText(/You can't write in the chat until/)).toBeVisible();
  await expect(portal.getByText(/Too many spoilers/)).toBeVisible();
  await portal.goBack();
  await expect(portal.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();
  await context.close();
  expect(consoleErrors).toEqual([]);
});

test('the card Portal offers its actions only to who can act on the member', async ({
  page,
  browser,
  request,
  consoleErrors,
}) => {
  // Sasha becomes an R5, with a device in the portal: Dax (R4) sees her card, without the actions.
  expect(
    (await request.post('http://localhost:8182/auth/test/set-rank?nickname=Sasha&rank=R5')).status(),
  ).toBe(204);
  const context = await browser.newContext({ baseURL: 'http://localhost:8182' });
  const portal = await context.newPage();
  await portal.goto('/auth/test/portal-link?nickname=Sasha');
  await portal.getByRole('button', { name: 'Sign in' }).click();
  await expect(portal.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
  await context.close();

  await signIn(page, 'dax');
  const { rows } = (await (await page.request.get('/api/admin/members?status=any')).json()) as MembersPage;
  const sasha = rows.find((r) => r.nickname === 'Sasha');
  if (!sasha) throw new Error('the seed has no Sasha');
  await page.goto(`/admin/members/${sasha.member.id}`);
  await expect(page.getByText(/Last used/)).toBeVisible();
  for (const name of ['Create sign-in link', 'Sign out of the portal', 'Link Discord account'])
    await expect(page.getByRole('button', { name })).toHaveCount(0);

  // An Admin can act on her: the same card offers both.
  const admin = await browser.newPage({ baseURL: 'http://localhost:8181' });
  await signIn(admin, 'root');
  await admin.goto(`/admin/members/${sasha.member.id}`);
  await expect(admin.getByRole('button', { name: 'Sign out of the portal' })).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Link Discord account' })).toBeVisible();
  await admin.close();
  expect(consoleErrors).toEqual([]);
});

/**
 * What the MutationCache of the panel holds, as text: the test reaches the QueryClient through the React tree (the
 * QueryClientProvider holds it in its props), so the check runs on the real cache of the real page.
 */
const mutationCacheText = (page: Page) =>
  page.evaluate(() => {
    const root = document.getElementById('root');
    const key = root && Object.keys(root).find((k) => k.startsWith('__reactContainer$'));
    if (!root || !key) throw new Error('no React root');
    type Fiber = { child: Fiber | null; sibling: Fiber | null; memoizedProps: unknown };
    type Client = { getMutationCache(): { getAll(): { state: { data: unknown } }[] } };
    const stack = [(root as unknown as Record<string, Fiber>)[key]];
    while (stack.length > 0) {
      const fiber = stack.pop();
      if (!fiber) continue;
      const client = (fiber.memoizedProps as { client?: Client } | null)?.client;
      if (client?.getMutationCache)
        return JSON.stringify(
          client
            .getMutationCache()
            .getAll()
            .map((m) => m.state.data),
        );
      stack.push(fiber.sibling as Fiber, fiber.child as Fiber);
    }
    throw new Error('no QueryClient in the React tree');
  });

test('the personal link leaves the page and the MutationCache when its modal closes, with Escape or with Done', async ({
  page,
  consoleErrors,
}) => {
  const linkInput = (p: Page) =>
    p.getByRole('dialog', { name: 'Personal link to the portal' }).getByLabel('Personal link');
  await signIn(page, 'dax');
  await page.goto('/admin/members/add');
  await page.getByRole('switch', { name: 'This player has no Discord' }).click();
  await page.getByLabel('Player ID').fill('411111161');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByText('Found on Whiteout Stats')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  const first = await linkInput(page).inputValue();
  expect(first).toMatch(/\/auth\/link\/[\w-]{43}$/);
  expect(await mutationCacheText(page)).toContain(first);

  // Escape closes the modal of Add member: the url is gone from the page and from the cache.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/admin/members/${UUID.source.slice(1, -1)}$`, 'i'));
  await expect.poll(() => mutationCacheText(page)).not.toContain(first);
  await expect(page.getByText(first)).toHaveCount(0);

  // The card Portal makes a new link: a reopening shows the new one, never the old; Done clears it again.
  await page.getByRole('button', { name: 'Create sign-in link' }).click();
  const second = await linkInput(page).inputValue();
  expect(second).not.toBe(first);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => mutationCacheText(page)).not.toContain(second);
  await page.getByRole('button', { name: 'Create sign-in link' }).click();
  const third = await linkInput(page).inputValue();
  expect(third).not.toBe(second);
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => mutationCacheText(page)).not.toContain(third);
  expect(await mutationCacheText(page)).not.toMatch(/auth\/link\//);
  expect(consoleErrors).toEqual([]);
});
