import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

// A key pair of the hosting platform, new at every run: the public half goes to the server of the stories, the private
// half stays in the environment of the runner to sign the identity of the story. Nothing is committed. The workers load
// this file again with the environment of the runner: they keep its key instead of making another.
if (!process.env.E2E_PLATFORM_PRIVATE_KEY) {
  process.env.E2E_PLATFORM_PRIVATE_KEY = generateKeyPairSync('ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();
}
const platformPublicKey =
  createPublicKey(createPrivateKey(process.env.E2E_PLATFORM_PRIVATE_KEY)).export({ format: 'jwk' }).x ?? '';

/**
 * The end-to-end stories on tests/e2e/server.ts: a seeded test database, the fake sign-in,
 * the real admin app and web/dist. Build the web first: pnpm --dir web build.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: 'http://localhost:8181', trace: 'retain-on-failure' },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'] },
      testIgnore: /(portal\/|(basePath|platform)\.spec\.ts$)/,
    },
    // The stories follow the desktop layout; every page is also opened on a phone.
    {
      name: 'phone',
      use: { ...devices['Pixel 7'] },
      testIgnore: /(portal\/|portalAdmin|portalChannels|(s\d|actions|activity|basePath|platform)\.spec\.ts$)/,
    },
    // The same panel served under a path of its address (a proxy that keeps the path).
    {
      name: 'panel-under-path',
      testMatch: /basePath\.spec\.ts$/,
      use: { ...devices['Desktop Chrome'] },
    },
    // The panel that takes only the identities signed by a hosting platform (the third panel of the server).
    {
      name: 'panel-platform',
      testMatch: /platform\.spec\.ts$/,
      use: { ...devices['Desktop Chrome'] },
    },
    // The portal of the members: its own origin on the same server, on a phone.
    {
      name: 'portal',
      testMatch: /portal\/.*\.spec\.ts$/,
      testIgnore: /portal\/desktop\//,
      use: { ...devices['Pixel 7'], baseURL: 'http://localhost:8182' },
    },
    // The same portal with a mouse: the one story where Enter sends (a finger has Enter for the new line).
    {
      name: 'portal-desktop',
      testMatch: /portal\/desktop\/.*\.spec\.ts$/,
      use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:8182' },
    },
  ],
  webServer: {
    command: 'node tests/e2e/server.ts',
    cwd: '..',
    url: 'http://localhost:8181/admin/login',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: { E2E_PLATFORM_PUBLIC_KEY: platformPublicKey },
  },
});
