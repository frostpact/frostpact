import { Worker } from 'node:worker_threads';
import type { DonationGifOptions } from './options.ts';

/** Drawing takes ~1 s; past this something is wrong and the announcement goes out without the GIF. */
export const RENDER_TIMEOUT_MS = 20_000;

/**
 * Draws the GIF in a worker thread: the CPU work never blocks the bot, which must answer Discord interactions
 * within 3 s.
 */
export function renderGifInWorker(
  opts: DonationGifOptions,
  timeoutMs = RENDER_TIMEOUT_MS,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { workerData: opts });
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(
      () => settle(() => reject(new Error(`GIF drawing took longer than ${timeoutMs} ms`))),
      timeoutMs,
    );
    worker.once('message', (bytes: Uint8Array) => settle(() => resolve(bytes)));
    worker.once('error', (err) => settle(() => reject(err)));
    worker.once('exit', (code) => settle(() => reject(new Error(`GIF worker stopped with code ${code}`))));
  });
}
