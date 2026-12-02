import { discordMessages, discordSent, expect, resetSeed, signInWithLink, test } from './fixtures';

resetSeed();

async function openSuggestions(page: import('@playwright/test').Page): Promise<void> {
  await signInWithLink(page, 'Sasha');
  await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'More' }).click();
  await page.getByRole('link', { name: 'Suggestions' }).click();
  await expect(page.getByRole('heading', { name: 'Suggestions' })).toBeVisible();
}

test('Sasha votes on a suggestion and the vote stays', async ({ page, consoleErrors }) => {
  await openSuggestions(page);
  const row = page.getByRole('link', { name: /More bear traps/ });
  await expect(row).toContainText('ELM');
  await row.click();
  await expect(page.getByText('by Vik')).toBeVisible();

  const agree = (n: number) => page.getByRole('button', { name: `Agree: ${n}`, exact: true });
  const disagree = (n: number) => page.getByRole('button', { name: `Disagree: ${n}`, exact: true });
  await expect(agree(0)).toBeVisible();
  await agree(0).click();
  await expect(agree(1)).toHaveAttribute('aria-pressed', 'true');
  await disagree(0).click();
  await expect(disagree(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(agree(0)).toHaveAttribute('aria-pressed', 'false');

  await page.reload();
  await expect(disagree(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(agree(0)).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test('an anonymous suggestion hides Sasha, but her reply carries her name; the second one is too soon', async ({
  page,
  request,
  consoleErrors,
}) => {
  await openSuggestions(page);
  const post = async () => {
    await page.getByRole('link', { name: 'New suggestion' }).click();
    await page.getByLabel('Title').fill('Night events');
    await page.getByLabel('Description').fill('Please');
    const anonymous = page.getByRole('switch', { name: /Post anonymously/ });
    if ((await anonymous.getAttribute('aria-checked')) !== 'true') await anonymous.click();
    await page.getByRole('button', { name: 'Post', exact: true }).click();
  };
  await post();
  await expect(page.getByText('by Anonymous member')).toBeVisible();
  await expect(
    page.getByText('Your suggestion is anonymous, but your replies show your name, as on Discord.'),
  ).toBeVisible();

  const cards = await discordMessages(request, 'Night events');
  expect(cards.length).toBeGreaterThan(0);
  expect(cards.some((m) => m.embeds[0]?.description?.endsWith('by Anonymous member'))).toBe(true);
  expect(JSON.stringify(cards)).not.toContain('Sasha');

  const composer = page.getByRole('combobox', { name: 'Night events', exact: true });
  await composer.fill('First!');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect
    .poll(async () => (await discordSent(request, 'Night events')).map((m) => [m.username, m.content]))
    .toContainEqual(['Sasha · portal', 'First!']);

  // A second suggestion right away is refused by the server's limit.
  await page.goto('/portal/suggestions/new');
  await page.getByLabel('Title').fill('Another one');
  await page.getByLabel('Description').fill('Again');
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'every 10 minutes' })).toBeVisible();
  // The browser logs the 422 of the refused request, once; nothing else is allowed in the console.
  expect(consoleErrors.filter((e) => /status of 422/.test(e))).toHaveLength(1);
  expect(consoleErrors.filter((e) => !/status of 422/.test(e))).toEqual([]);
  consoleErrors.length = 0;
});

test('the address of a suggestion that is not a number leads to the list', async ({ page }) => {
  await signInWithLink(page, 'Sasha');
  await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
  await page.goto('/portal/suggestions/abc');
  await expect(page).toHaveURL(/\/portal\/suggestions$/);
  await expect(page.getByRole('heading', { name: 'Suggestions' })).toBeVisible();
});

test('the replies leave the page while Sasha changes the status: the sheet stays and Save closes it', async ({
  page,
  request,
  consoleErrors,
}) => {
  // Sasha becomes R5 of ELM: she changes the status of the suggestions of her alliance.
  expect((await request.post('/auth/test/set-rank?nickname=Sasha&rank=R5')).status()).toBe(204);
  await openSuggestions(page);
  await page.getByRole('link', { name: /More bear traps/ }).click();
  await expect(page.getByRole('combobox', { name: 'More bear traps', exact: true })).toBeVisible();
  const path = new URL(page.url()).pathname.replace('/portal/', '/api/portal/');
  // From now on the post cannot be read (Discord down): the suggestion read again comes without its replies.
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const answer = await route.fetch();
      await route.fulfill({ response: answer, json: { ...(await answer.json()), thread: null } });
    },
  );
  // The answer of Save waits for the page without the replies: the stream tells the change of status first.
  const noReplies = page.getByText('Replies are not in the portal right now.');
  let drawnFirst = false;
  await page.route(
    (url) => url.pathname === `${path}/status`,
    async (route) => {
      const answer = await route.fetch();
      drawnFirst = await noReplies.waitFor({ timeout: 10_000 }).then(
        () => true,
        () => false,
      );
      await route.fulfill({ response: answer });
    },
  );
  await page.getByRole('button', { name: 'Change status' }).click();
  const sheet = page.getByRole('dialog', { name: 'Change status' });
  await sheet.getByLabel('Under review').check();
  await sheet.getByLabel('Reason (optional)').fill('Looking at it');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toBeHidden();
  expect(drawnFirst).toBe(true);
  await expect(noReplies).toBeVisible();
  await expect(page.getByText('Looking at it')).toBeVisible();
  expect(consoleErrors).toEqual([]);
});
