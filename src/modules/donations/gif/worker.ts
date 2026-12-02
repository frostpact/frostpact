import { parentPort, workerData } from 'node:worker_threads';
import type { DonationGifOptions } from './options.ts';
import { renderDonationGif } from './render.ts';

// One GIF per worker: the parent starts one per announcement and ends it after the answer.
parentPort?.postMessage(renderDonationGif(workerData as DonationGifOptions));
