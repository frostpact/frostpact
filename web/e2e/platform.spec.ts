import { randomBytes, sign, createPrivateKey } from 'node:crypto';
import { expect, test } from './fixtures';

/**
 * The staff panel that takes only the identities signed by a hosting platform (the third panel of
 * tests/e2e/server.ts): the identity comes in the Frostpact-Identity header of every request, no cookie is set, and
 * Sign out goes to the platform. The key pair is made by web/playwright.config.ts at every load. As the proxy of the
 * platform does, every request to the panel gets a token of its own, signed when it leaves the browser; the requests
 * to the platform get none.
 */
const ORIGIN = 'http://localhost:8184';
const PANEL = `${ORIGIN}/s/platform`;
const PLATFORM = 'http://localhost:8199';
const ROOT_DISCORD_ID = '200000000000000001';

function identityOf(sub: string): string {
  const pem = process.env.E2E_PLATFORM_PRIVATE_KEY;
  if (!pem) throw new Error('web/playwright.config.ts did not set E2E_PLATFORM_PRIVATE_KEY');
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const iat = Math.floor(Date.now() / 1000);
  const signed = `${part({ alg: 'EdDSA', typ: 'JWT' })}.${part({
    sub,
    aud: PANEL,
    iat,
    exp: iat + 60,
    jti: randomBytes(16).toString('hex'),
  })}`;
  return `${signed}.${sign(null, Buffer.from(signed), createPrivateKey(pem)).toString('base64url')}`;
}

test('the panel works with the identity of the platform, without a cookie, and signs out to the platform', async ({
  page,
  consoleErrors,
}) => {
  const sent: string[] = [];
  await page.route(`${ORIGIN}/**`, (route) => {
    const identity = identityOf(ROOT_DISCORD_ID);
    sent.push(identity);
    return route.continue({ headers: { ...route.request().headers(), 'Frostpact-Identity': identity } });
  });
  await page.goto(`${PANEL}/admin/members`);
  await expect(page.getByRole('heading', { name: 'Members' }).first()).toBeVisible();
  await expect(page.getByText('FrostyChief').first()).toBeVisible();

  // A reload stays on the page: every request carries the header again.
  await page.reload();
  await expect(page).toHaveURL(`${PANEL}/admin/members`);
  await expect(page.getByText('FrostyChief').first()).toBeVisible();

  // Nothing of the panel set a cookie.
  expect(await page.context().cookies(ORIGIN)).toEqual([]);

  // The page, its files and its API calls went through the route, each with its own token.
  expect(sent.length).toBeGreaterThan(1);

  // Sign out leaves for the platform (a page of the test stands in for it: nothing listens on that address), without
  // an identity.
  const toPlatform: (string | undefined)[] = [];
  await page.route(`${PLATFORM}/**`, (route) => {
    toPlatform.push(route.request().headers()['frostpact-identity']);
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<title>platform</title>' });
  });
  await page.getByRole('button', { name: /^Signed in as / }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(`${PLATFORM}/auth/sign-out`);
  expect(toPlatform.length).toBeGreaterThan(0);
  expect(toPlatform.filter((identity) => identity !== undefined)).toEqual([]);

  // Without the header there is no one.
  const anonymous = await page.context().browser()!.newContext();
  try {
    expect((await anonymous.request.get(`${PANEL}/api/admin/me`)).status()).toBe(401);
  } finally {
    await anonymous.close();
  }
  expect(consoleErrors).toEqual([]);
});
