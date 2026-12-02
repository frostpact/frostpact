import { describe, expect, it } from 'vitest';
import type { DonationGifOptions } from '../../../src/modules/donations/gif/options.ts';
import { renderDonationGif } from '../../../src/modules/donations/gif/render.ts';
import { GIF_FRAMES, goalCrossTime } from '../../../src/modules/donations/gif/scene.ts';

const thanks: DonationGifOptions = { kind: 'donation', coffees: 3, goalFrom: 0.45, goalTo: 0.6 };
const goal: DonationGifOptions = { kind: 'donation', coffees: 6, goalFrom: 0.85, goalTo: 1.15 };
const monthly: DonationGifOptions = { kind: 'subscription', coffees: 1, goalFrom: 0.6, goalTo: 0.75 };
const noGoal: DonationGifOptions = { kind: 'donation', coffees: 1, goalFrom: null, goalTo: null };
const SLOW = 60_000;

/** Walks the GIF blocks: size, number of images and the NETSCAPE loop extension. */
function gifInfo(bytes: Uint8Array) {
  const b = Buffer.from(bytes);
  const header = b.subarray(0, 6).toString('latin1');
  const width = b.readUInt16LE(6);
  const height = b.readUInt16LE(8);
  const packed = b[10] ?? 0;
  let p = 13;
  if (packed & 0x80) p += 3 * 2 ** ((packed & 0x07) + 1);
  let frames = 0;
  let loops = false;
  const skipSubBlocks = () => {
    for (;;) {
      const size = b[p++] ?? 0;
      if (size === 0) return;
      p += size;
    }
  };
  for (;;) {
    const id = b[p++];
    if (id === 0x3b) break;
    if (id === 0x21) {
      const label = b[p++];
      if (label === 0xff && b.subarray(p + 1, p + 12).toString('latin1') === 'NETSCAPE2.0') loops = true;
      skipSubBlocks();
    } else if (id === 0x2c) {
      frames++;
      const flags = b[p + 8] ?? 0;
      p += 9;
      if (flags & 0x80) p += 3 * 2 ** ((flags & 0x07) + 1);
      p += 1;
      skipSubBlocks();
    } else {
      throw new Error(`unexpected GIF block 0x${(id ?? 0).toString(16)} at ${p - 1}`);
    }
  }
  return { header, width, height, frames, loops };
}

describe('renderDonationGif', () => {
  it(
    'draws a looping 640×260 GIF of 92 frames',
    () => {
      expect(gifInfo(renderDonationGif(thanks))).toEqual({
        header: 'GIF89a',
        width: 640,
        height: 260,
        frames: GIF_FRAMES,
        loops: true,
      });
      expect(GIF_FRAMES).toBe(92);
    },
    SLOW,
  );

  it(
    'stays under 4 MB, also with the goal burst',
    () => {
      expect(renderDonationGif(goal).length).toBeLessThan(4_000_000);
    },
    SLOW,
  );

  it(
    'draws the same GIF for the same input',
    () => {
      expect(Buffer.from(renderDonationGif(thanks)).equals(Buffer.from(renderDonationGif(thanks)))).toBe(
        true,
      );
    },
    SLOW,
  );

  it(
    'draws a different GIF for each variant',
    () => {
      const all = [thanks, goal, monthly, noGoal, { ...thanks, coffees: 9 }].map((o) =>
        Buffer.from(renderDonationGif(o)).toString('base64'),
      );
      expect(new Set(all).size).toBe(all.length);
    },
    SLOW,
  );
});

describe('goalCrossTime', () => {
  it('is the moment the bar passes 100%, only when this donation crosses it', () => {
    const t = goalCrossTime(0.85, 1.15);
    expect(t).not.toBeNull();
    expect(t).toBeGreaterThanOrEqual(1.5);
    expect(t).toBeLessThanOrEqual(2.4);
    expect(goalCrossTime(0.45, 0.6)).toBeNull();
    expect(goalCrossTime(1.1, 1.3)).toBeNull();
    expect(goalCrossTime(0.5, 1)).toBeCloseTo(2.4, 5);
    expect(goalCrossTime(null, null)).toBeNull();
  });
});
