import { expect, signIn, test } from './fixtures';

/** The Admin chooses which channels are in the portal. */
test.beforeEach(async ({ request }) => {
  expect((await request.post('/auth/test/reset')).status()).toBe(204);
});
test.afterEach(async ({ page, request }) => {
  // The reset publishes live events (it unlinks and links the chat channels): a page still open would reload what the
  // reset just deleted, and its 404 would count as a console error of the test.
  await page.close();
  await request.post('/auth/test/reset');
});

test('the Admin links a channel to the portal and unlinks it', async ({ page, consoleErrors }) => {
  await signIn(page, 'root');
  await page.getByRole('link', { name: 'Portal channels' }).click();
  await expect(page.getByRole('main').getByRole('heading', { name: 'Portal channels' })).toBeVisible();
  // The line on top says where to read and write in these channels, and the sidebar has the same way in.
  const chat = 'http://localhost:8182/portal/chat';
  await expect(page.getByRole('main').getByRole('link', { name: 'portal chat' })).toHaveAttribute(
    'href',
    chat,
  );
  await expect(page.getByRole('complementary').getByRole('link', { name: 'Portal chat' })).toHaveAttribute(
    'target',
    '_blank',
  );
  // The seed has linked these two: the switch of a channel that is not linked is off.
  await expect(page.getByRole('switch', { name: 'In the portal: #elm-chat' })).toBeChecked();
  const events = page.getByRole('switch', { name: 'In the portal: #elm-events' });
  await expect(events).not.toBeChecked();

  await events.click();
  await expect(page.getByText('Linked to the portal: #elm-events')).toBeVisible();
  await expect(events).toBeChecked();

  await events.click();
  const confirm = page.getByRole('dialog', { name: 'Unlink #elm-events from the portal?' });
  await expect(confirm).toBeVisible();
  // Every name the dialog has while it closes: never "Unlink # from the portal?".
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { dialogNames: string[] }).dialogNames = seen;
    new MutationObserver(() => {
      for (const d of document.querySelectorAll('[role="dialog"]'))
        seen.push(d.getAttribute('aria-label') ?? '');
    }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  await confirm.getByRole('button', { name: 'Unlink' }).click();
  await expect(page.getByText('Unlinked from the portal: #elm-events')).toBeVisible();
  await expect(events).not.toBeChecked();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const names = await page.evaluate(() => (window as unknown as { dialogNames: string[] }).dialogNames);
  // The observer did see the dialog while it closed (not a vacuous list), always with the name of the channel.
  expect(names.length).toBeGreaterThan(0);
  expect(new Set(names)).toEqual(new Set(['Unlink #elm-events from the portal?']));
  expect(consoleErrors).toEqual([]);
});

test('a channel the bot cannot link says why, to a screen reader too', async ({ page, consoleErrors }) => {
  // The channels route as the server gives it, with #elm-events where the bot lacks Manage Webhooks.
  await page.route('**/api/admin/portal/channels', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { groups: { channels: { name: string; botCanLink: boolean }[] }[] };
    for (const g of body.groups)
      for (const c of g.channels) if (c.name === 'elm-events') c.botCanLink = false;
    await route.fulfill({ response: res, json: body });
  });
  await signIn(page, 'root');
  await page.getByRole('link', { name: 'Portal channels' }).click();
  const events = page.getByRole('switch', { name: 'In the portal: #elm-events' });
  await expect(events).toBeDisabled();
  await expect(events).toHaveAccessibleDescription('The bot needs Manage Webhooks in this channel.');
  expect(consoleErrors).toEqual([]);
});

test('the forums are in the list with their kind, and #suggestions says where it is shown', async ({
  page,
  consoleErrors,
}) => {
  await signIn(page, 'root');
  await page.getByRole('link', { name: 'Portal channels' }).click();
  const guides = page.getByRole('switch', { name: 'In the portal: #guides' });
  await expect(guides).toBeChecked();
  await expect(
    page.getByRole('listitem').filter({ has: guides }).getByText('Forum', { exact: true }),
  ).toBeVisible();
  const shots = page.getByRole('switch', { name: 'In the portal: #screenshots' });
  await expect(
    page.getByRole('listitem').filter({ has: shots }).getByText('Media', { exact: true }),
  ).toBeVisible();
  const suggestions = page.getByRole('switch', { name: 'In the portal: #suggestions' });
  await expect(suggestions).not.toBeChecked();
  await expect(suggestions).toBeDisabled();
  await expect(suggestions).toHaveAccessibleDescription('Shown in the portal by Suggestions.');

  await guides.click();
  const confirm = page.getByRole('dialog', { name: 'Unlink #guides from the portal?' });
  await expect(
    confirm.getByText(/The posts of the forum and the messages saved for the portal are deleted/),
  ).toBeVisible();
  await confirm.getByRole('button', { name: 'Unlink' }).click();
  await expect(page.getByText('Unlinked from the portal: #guides')).toBeVisible();
  await expect(guides).not.toBeChecked();
  expect(consoleErrors).toEqual([]);
});
