import { expect, notAskedYet, PANEL_ORIGIN, resetSeed, signInWithLink, test, VIK } from './fixtures';

resetSeed();

test('Sasha: profile accounts, gift codes per farm, language, and Delete my data', async ({
  page,
  consoleErrors,
}) => {
  await signInWithLink(page, 'Sasha');
  // The only navigation of the page: its name changes with the language.
  const bar = page.getByRole('navigation');
  await bar.getByRole('link', { name: 'Profile' }).click();
  await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible();
  await expect(page.getByRole('main').getByText('Sasha', { exact: true })).toBeVisible();
  await expect(page.getByText('SashaFarm', { exact: true })).toBeVisible();

  // The gift codes of the farm: off, then on again, each saved by the server.
  const farm = page.getByRole('switch', { name: 'Gift codes on: SashaFarm', exact: true });
  await expect(farm).toBeChecked();
  const saved = () =>
    page.waitForResponse(
      (r) => r.url().includes('/api/portal/accounts/') && r.request().method() !== 'GET' && r.ok(),
    );
  let wait = saved();
  await farm.click();
  await wait;
  await expect(farm).not.toBeChecked();
  await page.reload();
  await expect(page.getByRole('switch', { name: 'Gift codes on: SashaFarm', exact: true })).not.toBeChecked();
  wait = saved();
  await page.getByRole('switch', { name: 'Gift codes on: SashaFarm', exact: true }).click();
  await wait;
  await page.reload();
  await expect(page.getByRole('switch', { name: 'Gift codes on: SashaFarm', exact: true })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Gift codes on: Sasha', exact: true })).toBeChecked();

  // Russian: applied at once and still there after a reload.
  await page.getByLabel('Language').selectOption('ru');
  await expect(bar.getByRole('link', { name: 'Профиль' })).toBeVisible();
  await page.reload();
  await expect(bar.getByRole('link', { name: 'Профиль' })).toBeVisible();
  await page.getByLabel('Язык').selectOption('en');
  await expect(bar.getByRole('link', { name: 'Profile' })).toBeVisible();

  // Delete my data: the button waits for the word, then the member is signed out.
  await bar.getByRole('link', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Delete my data' }).click();
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: 'Delete my data' });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Type DELETE to confirm').fill('DELETE');
  await confirm.click();
  await expect(page).toHaveURL(/\/portal\/signin/);
  await expect(page.getByRole('link', { name: 'Sign in with Discord' })).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test('Mirek sees his request waiting', async ({ page, consoleErrors }) => {
  await signInWithLink(page, 'Mirek');
  await expect(page.getByText('Your request to join ELM is waiting for the staff.')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0);
  expect(consoleErrors).toEqual([]);
});

test('Olga sees why her request was not accepted', async ({ page, consoleErrors }) => {
  await signInWithLink(page, 'Olga');
  await expect(page.getByText('Your request to join ELM was not accepted.')).toBeVisible();
  await expect(page.getByText('Reason: Wrong alliance')).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test('Sign out asks a member without Discord first, and ends the session once confirmed', async ({
  page,
  consoleErrors,
}) => {
  await signInWithLink(page, 'Sasha');
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign out?' });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText(
      'Without Discord you can come back only with a new personal link from your alliance staff.',
    ),
  ).toBeVisible();

  // Cancel (and Escape) stay in.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/portal\/more/);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/portal\/more/);

  // Confirm: out, on Sign in with the line for who lost the access.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await dialog.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/portal\/signin/);
  await expect(page.getByText('Lost access? Ask your alliance staff for a new personal link.')).toBeVisible();
  await page.goto('/portal/profile');
  await expect(page).toHaveURL(/\/portal\/signin/);
  expect(consoleErrors).toEqual([]);
});

test('Sign out of a member with Discord asks nothing', async ({ page, consoleErrors }) => {
  await page.goto('/auth/test/login?discord=300000000000000002&returnTo=%2Fportal%2Fmore');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/portal\/signin/);
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(consoleErrors).toEqual([]);
});

test('the bar of a member has Events between Chat and Gift codes', async ({ page, consoleErrors }) => {
  await signInWithLink(page, 'Sasha');
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link')).toHaveText([
    'Chat',
    'Events',
    'Gift codes',
    'Profile',
    'More',
  ]);
  expect(consoleErrors).toEqual([]);
});

test('the staff page of a push takes staff to the requests of the panel, and a member home', async ({
  page,
  browser,
  consoleErrors,
}) => {
  // The panel has its own session: staff signed in there land on the requests, the others on its sign-in page.
  await page.goto(`${PANEL_ORIGIN}/auth/test/login?as=dax&returnTo=%2Fadmin%2Foverview`);
  await page.waitForURL('**/admin/overview');
  await page.goto(`/auth/test/login?discord=${VIK}`);
  await expect(page.getByText("You haven't finished your registration.")).toBeVisible();
  await page.goto('/portal/staff/requests');
  await expect(page).toHaveURL(`${PANEL_ORIGIN}/admin/requests`);

  const context = await browser.newContext({ baseURL: 'http://localhost:8182' });
  const member = await context.newPage();
  await member.goto('/auth/test/portal-link?nickname=Sasha');
  await member.getByRole('button', { name: 'Sign in' }).click();
  // The sign-in has to be over (the session cookie set) before the next address is opened.
  await expect(member.getByRole('heading', { name: 'Chat' })).toBeVisible();
  await member.goto('/portal/staff/requests');
  // Home, which opens the chat of a member.
  await expect(member).toHaveURL('http://localhost:8182/portal/chat');
  await context.close();
  expect(consoleErrors).toEqual([]);
});

test.describe('a browser not asked yet', () => {
  test('only a waiting member with no Discord can ask for notifications on the status page', async ({
    page,
    consoleErrors,
  }) => {
    await notAskedYet(page);
    await signInWithLink(page, 'Mirek');
    await expect(page.getByRole('button', { name: 'Notify me on this phone' })).toBeVisible();
    await page.goto('/auth/test/login?discord=300000000000000003');
    await expect(page.getByText('Your request to join ELM is waiting for the staff.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Notify me on this phone' })).toHaveCount(0);
    expect(consoleErrors).toEqual([]);
  });
});

test('More has Tickets, Suggestions and Donations above Sign out', async ({ page, consoleErrors }) => {
  await signInWithLink(page, 'Sasha');
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'More' }).click();
  await expect(page.getByRole('heading', { name: 'More' })).toBeVisible();
  const main = page.getByRole('main');
  for (const name of ['Tickets', 'Suggestions', 'Donations']) {
    await expect(main.getByRole('link', { name })).toBeVisible();
  }
  const signOut = await main.getByRole('button', { name: 'Sign out' }).boundingBox();
  for (const name of ['Tickets', 'Suggestions', 'Donations']) {
    const link = await main.getByRole('link', { name }).boundingBox();
    expect(link!.y).toBeLessThan(signOut!.y);
  }
  expect(consoleErrors).toEqual([]);
});

// No consoleErrors in the next two: the browser logs the 500 the story makes the server answer.
test('the status page says when the language was not saved', async ({ page }) => {
  await signInWithLink(page, 'Mirek');
  await expect(page.getByText('Your request to join ELM is waiting for the staff.')).toBeVisible();
  await page.route('**/api/portal/me/prefs', (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'error', message: 'boom', ref: 'r1' } }),
        })
      : route.continue(),
  );
  const card = page.locator('section', { has: page.locator('#language') });
  await page.locator('#language').selectOption('tr');
  await expect(card.getByRole('alert')).toHaveText('Bir şeyler ters gitti. Bir dakika sonra tekrar dene.');
});

test('the devices card tries the read again', async ({ page }) => {
  let failed = false;
  await page.route('**/api/portal/me/devices', (route) => {
    if (failed || route.request().method() !== 'GET') return route.continue();
    failed = true;
    return route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'error', message: 'boom', ref: 'r1' } }),
    });
  });
  await signInWithLink(page, 'Sasha');
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'Profile' })
    .click();
  const card = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Signed-in devices' }) });
  await expect(card.getByRole('alert')).toBeVisible();
  await card.getByRole('button', { name: 'Try again' }).click();
  await expect(card.getByText('This device')).toBeVisible();
});

test('Back from the farm typed by hand goes to its Player ID', async ({ page, consoleErrors }) => {
  await signInWithLink(page, 'Sasha');
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'Profile' })
    .click();
  await page.getByRole('button', { name: 'Add farm' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Player ID').fill('511111199');
  await sheet.getByRole('button', { name: 'Continue' }).click();
  await expect(sheet.getByText("We couldn't find this Player ID.")).toBeVisible();
  await sheet.getByRole('button', { name: 'Back' }).click();
  await expect(sheet.getByLabel('Player ID')).toHaveValue('511111199');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet).toHaveCount(0);
  expect(consoleErrors).toEqual([]);
});

test('with the main account only the card says 0 farm accounts and still offers Add farm', async ({
  page,
  consoleErrors,
}) => {
  await signInWithLink(page, 'Sasha');
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'Profile' })
    .click();
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Game accounts' }) });
  await card.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(card.getByText('SashaFarm', { exact: true })).toHaveCount(0);
  await expect(card.getByText(/^0 farm accounts · maximum \d+$/)).toBeVisible();
  await expect(card.getByRole('button', { name: 'Add farm' })).toBeEnabled();
  expect(consoleErrors).toEqual([]);
});
