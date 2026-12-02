import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorMessage } from '../../core/logger.ts';

/**
 * uploads/ and cache/ under PORTAL_MEDIA_DIR, each probed with a write; the bridge does not start when the bot cannot
 * write there.
 */
export function ensureMediaDirs(dir: string): void {
  try {
    for (const sub of ['uploads', 'cache']) {
      mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 });
      const probe = join(dir, sub, `.write-test-${process.pid}`);
      writeFileSync(probe, '');
      rmSync(probe);
    }
  } catch (err) {
    throw new Error(
      `PORTAL_MEDIA_DIR ${dir} is not writable by the bot: ${errorMessage(err)} (fix the owner or the permissions of the folder)`,
    );
  }
}

/** A file written whole or not at all: a temporary file next to it, then `rename`; only the owner can read it. */
export async function writeAtomic(path: string, data: Uint8Array): Promise<void> {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, data, { mode: 0o600 });
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}
