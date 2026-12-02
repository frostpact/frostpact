import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { IdentityId } from '../../core/identity/types.ts';
import type { JobHandler } from '../../core/scheduler.ts';
import { chatEvent } from './live.ts';
import { permanent } from './outbox.ts';
import type { BridgeServices } from './services.ts';

export const ERASE_JOB = 'bridge.delete_on_discord';
const CHUNK = 50;
const MAX_ATTEMPTS = 5;
/** The wait before the next round for the items that failed on a transient error, by round. */
const RETRY_WAIT_MS = [60_000, 300_000, 1_500_000, 3_600_000] as const;

interface EraseItem {
  channelId: string;
  messageId: string;
}

interface ErasePayload {
  items: EraseItem[];
  /** Rounds already done: a new job carries only the items that failed in the previous one. */
  round?: number;
}

/**
 * Delete my data and /unregister: the messages the person wrote from the portal leave the
 * database at once, and Discord in a job with its own retries. What they wrote on Discord stays.
 * The ids are read by the DELETE and the jobs are written in the same transaction: either the rows are gone and the
 * jobs exist, or nothing changed and a new Delete my data finds the rows again.
 */
export async function eraseBridgeData(s: BridgeServices, identityId: IdentityId): Promise<void> {
  // Before the rows: deleting the messages takes the upload rows with it and the files would wait for the sweep.
  await s.uploads.eraseIdentity(identityId);
  const { rows, cacheFiles } = await s.repo.eraseIdentity(identityId, async (tx, deleted) => {
    const items: EraseItem[] = deleted.flatMap((r) =>
      r.discordMessageId === null ? [] : [{ channelId: r.channelId, messageId: r.discordMessageId }],
    );
    for (let i = 0; i < items.length; i += CHUNK) {
      await s.deps.scheduler.enqueueIn(
        tx,
        ERASE_JOB,
        s.deps.now(),
        { items: items.slice(i, i + CHUNK), round: 0 } satisfies ErasePayload,
        { maxAttempts: MAX_ATTEMPTS },
      );
    }
  });
  // The real status: a message still `sending` or `failed` was only ever visible to its author. First the portal forgets
  // the messages, whatever happens to the files of the cache below.
  for (const row of rows) s.deps.live.publish(chatEvent('delete', row));
  for (const file of cacheFiles) {
    await rm(join(s.deps.mediaDir, 'cache', file), { force: true }).catch((err: unknown) =>
      s.deps.logger.warn({ err, file }, 'delete my data: could not remove a file of the cache'),
    );
  }
}

/**
 * Every item is tried. A refusal that a new attempt does not change (403, missing permissions) is logged and left;
 * the items that failed on something transient go in a new job, alone, so the ones already done are not repeated.
 */
export function deleteOnDiscordJob(s: BridgeServices): JobHandler {
  return async (payload) => {
    const { items, round = 0 } = payload as ErasePayload;
    const again: EraseItem[] = [];
    let lastError: unknown = null;
    for (const item of items) {
      try {
        await s.outbox.deleteOnDiscord(item.channelId, item.messageId, true);
      } catch (err) {
        if (permanent(err)) {
          s.deps.logger.warn(
            { err, channelId: item.channelId },
            'delete my data: could not delete a message',
          );
        } else {
          again.push(item);
          lastError = err;
        }
      }
    }
    if (again.length === 0) return;
    if (round + 1 >= MAX_ATTEMPTS) throw lastError;
    const wait = RETRY_WAIT_MS[Math.min(round, RETRY_WAIT_MS.length - 1)] ?? 0;
    await s.deps.scheduler.enqueue(
      ERASE_JOB,
      new Date(s.deps.now().getTime() + wait),
      { items: again, round: round + 1 } satisfies ErasePayload,
      { maxAttempts: MAX_ATTEMPTS },
    );
  };
}
