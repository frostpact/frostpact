import { expect, test } from './fixtures';

/** The name of the installation: the page, its meta and the manifest of the portal. */
test('the portal carries the name of the installation', async ({ page, request, consoleErrors }) => {
  await page.goto('/portal/signin');
  await expect(page).toHaveTitle('Frostpact Portal');
  await expect(page.locator('meta[name="brand"]')).toHaveAttribute('content', 'Frostpact');
  const manifest = (await (await request.get('/portal/manifest.webmanifest')).json()) as Record<
    string,
    unknown
  >;
  expect(manifest).toMatchObject({
    name: 'Frostpact Portal',
    short_name: 'Frostpact',
    start_url: '/portal/',
  });
  // The notice of the project, with the link to the source code, on the sign-in page.
  await expect(page.getByText('Powered by', { exact: false })).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Frostpact (opens in a new tab)', exact: true }),
  ).toHaveAttribute('href', 'https://frostpact.com');
  await expect(page.getByRole('link', { name: 'Source code' })).toHaveAttribute(
    'href',
    'https://github.com/frostpact/frostpact',
  );
  await expect(page.getByRole('link', { name: 'License' })).toHaveAttribute(
    'href',
    'https://github.com/frostpact/frostpact/blob/main/LICENSE',
  );
  expect(consoleErrors).toEqual([]);
});
