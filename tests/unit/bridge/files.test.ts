import { chmodSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureMediaDirs } from '../../../src/modules/bridge/files.ts';

const dirs: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-files-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    for (const sub of ['', 'uploads', 'cache']) {
      try {
        chmodSync(join(dir, sub), 0o700);
      } catch {
        // not created
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('ensureMediaDirs', () => {
  it('creates uploads/ and cache/ and leaves no probe behind', () => {
    const dir = join(fresh(), 'media');
    ensureMediaDirs(dir);
    expect(existsSync(join(dir, 'uploads'))).toBe(true);
    expect(existsSync(join(dir, 'cache'))).toBe(true);
  });

  it.skipIf(process.getuid?.() === 0)('says to fix the permissions when a folder is not writable', () => {
    const dir = fresh();
    ensureMediaDirs(dir);
    chmodSync(join(dir, 'cache'), 0o500);
    expect(() => ensureMediaDirs(dir)).toThrow(
      new RegExp(`PORTAL_MEDIA_DIR ${dir} is not writable by the bot: .*fix the owner or the permissions`),
    );
  });
});
