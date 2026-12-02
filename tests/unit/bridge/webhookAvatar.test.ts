import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { webhookAvatar } from '../../../src/modules/bridge/services.ts';

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'brand-avatar-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

it('uses the icon of the brand folder when there is one', async () => {
  const dir = folder();
  writeFileSync(join(dir, 'icon-192.png'), Buffer.from([1, 2, 3]));
  expect([...((await webhookAvatar(dir)()) ?? [])]).toEqual([1, 2, 3]);
});

it('falls back to the icon of the build, or null without a build', async () => {
  let build: Uint8Array | null = null;
  try {
    build = new Uint8Array(readFileSync(resolve('web/dist/portal/icon-192.png')));
  } catch {
    build = null;
  }
  expect(await webhookAvatar(folder())()).toEqual(build);
});
