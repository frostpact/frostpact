// The screenshots of the README (docs/images). Start the server of the end-to-end tests first, from the repository root:
//   pnpm --dir web build && E2E_DATABASE_URL=<a test database> node tests/e2e/server.ts
// then, from the repository root: node web/scripts/screenshots.ts
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Page } from '@playwright/test';

const PANEL = 'http://localhost:8181';
const PORTAL = 'http://localhost:8182';
/** A person of the seed (tests/e2e/seed.ts) who is an approved member and sees the channels of the chat. */
const PORTAL_PERSON = 'Sasha';
const OUT = fileURLToPath(new URL('../../docs/images/', import.meta.url));

async function shoot(page: Page, name: string): Promise<void> {
  await page.waitForLoadState('load');
  // The pages load their data after the first paint, and the live stream keeps the network busy: a fixed wait.
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}${name}` });
  console.log(`docs/images/${name}`);
}

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
try {
  const desktop = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    timezoneId: 'UTC',
    locale: 'en-US',
  });
  const panel = await desktop.newPage();
  await panel.goto(`${PANEL}/auth/test/login?as=root&returnTo=${encodeURIComponent('/admin/overview')}`);
  await panel.waitForURL('**/admin/overview');
  await shoot(panel, 'panel-overview.png');
  await panel.goto(`${PANEL}/admin/members`);
  await shoot(panel, 'panel-members.png');

  const phone = await browser.newContext({
    ...devices['Pixel 7'],
    deviceScaleFactor: 1,
    timezoneId: 'UTC',
    locale: 'en-US',
  });
  const portal = await phone.newPage();
  await portal.goto(`${PORTAL}/auth/test/portal-link?nickname=${PORTAL_PERSON}`);
  await portal.getByRole('button', { name: 'Sign in' }).click();
  await portal.waitForURL((url) => url.pathname !== '/portal/link');
  await portal.goto(`${PORTAL}/portal/events`);
  await shoot(portal, 'portal-events.png');
  await portal.goto(`${PORTAL}/portal/chat`);
  // A channel with messages of the seed, not the empty list.
  await portal.getByRole('link', { name: /# elm-chat/ }).click();
  await portal.getByText('Welcome to the chat, Sasha!').waitFor();
  // The picture of the seed comes from the cache of the portal: wait until it is drawn.
  await portal.waitForFunction(() =>
    [...document.images].every((img) => img.complete && img.naturalWidth > 0),
  );
  await shoot(portal, 'portal-chat.png');
} finally {
  await browser.close();
}
