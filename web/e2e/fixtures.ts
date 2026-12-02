import { expect, test as base, type Page } from '@playwright/test';
import type { MembersPage } from '@api/admin';

export type Persona = 'root' | 'vik' | 'dax' | 'mira';

/** Every page of the test collects its console errors (a CSP violation is one): the test fails on any. */
export const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('console', (m) => {
      // The browser logs every 401 it receives: the panel answers them by going to Sign in, which the tests check.
      if (m.type() === 'error' && !/status of 401/.test(m.text())) errors.push(m.text());
    });
    page.on('pageerror', (e) => errors.push(e.message));
    await use(errors);
    expect(errors).toEqual([]);
  },
});
export { expect };

/** The fake sign-in of tests/e2e/testLogin.ts, then the page to come back to. */
export async function signIn(page: Page, persona: Persona, returnTo = '/admin/overview'): Promise<void> {
  await page.goto(`/auth/test/login?as=${persona}&returnTo=${encodeURIComponent(returnTo)}`);
  await page.waitForURL(`**${returnTo}`);
}

/** A member id is the uuid of the identity, never the snowflake. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The panel path of the member with this Discord user id: the uuid comes from the members API (the signed-in staff
 * must see the member's alliance). The ids change at every reset of the seed, so a test reads them after it.
 */
export async function memberPath(page: Page, discordUserId: string): Promise<string> {
  const res = await page.request.get('/api/admin/members?status=any');
  expect(res.status()).toBe(200);
  const { rows } = (await res.json()) as MembersPage;
  const found = rows.find((r) => r.member.discordUserId === discordUserId);
  if (!found) throw new Error(`the seed has no member with Discord user ${discordUserId}`);
  expect(found.member.id).toMatch(UUID);
  return `/admin/members/${found.member.id}`;
}
