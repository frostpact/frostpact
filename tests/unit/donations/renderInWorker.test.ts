import { describe, expect, it } from 'vitest';
import type { DonationGifOptions } from '../../../src/modules/donations/gif/options.ts';
import { renderDonationGif } from '../../../src/modules/donations/gif/render.ts';
import { renderGifInWorker } from '../../../src/modules/donations/gif/renderInWorker.ts';

const opts: DonationGifOptions = { kind: 'donation', coffees: 3, goalFrom: 0.45, goalTo: 0.6 };

describe('renderGifInWorker', () => {
  it('draws in a worker thread the same GIF as in the main thread', async () => {
    const inWorker = await renderGifInWorker(opts);
    expect(Buffer.from(inWorker).equals(Buffer.from(renderDonationGif(opts)))).toBe(true);
  }, 60_000);

  it('gives up after the time limit', async () => {
    await expect(renderGifInWorker(opts, 1)).rejects.toThrow('GIF drawing took longer than 1 ms');
  });
});
