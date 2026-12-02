import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import * as gifencModule from 'gifenc';
import { fileURLToPath } from 'node:url';
import type { DonationGifOptions } from './options.ts';
import { createScene, FONT_FAMILY, GIF_FPS, GIF_FRAMES, GIF_HEIGHT, GIF_WIDTH } from './scene.ts';

// gifenc is CommonJS: plain Node exposes its API on `default` only, while bundlers/vitest resolve its ESM build
// (named exports, empty `default`). Accept both shapes.
const { GIFEncoder, quantize, applyPalette } =
  typeof gifencModule.quantize === 'function' ? gifencModule : gifencModule.default;
const FONT_PATH = fileURLToPath(new URL('../../../../assets/fonts/LilitaOne-Regular.ttf', import.meta.url));
/** Every 6th frame feeds the palette: one palette for the whole GIF, so colours do not flicker between frames. */
const PALETTE_SAMPLE_EVERY = 6;
let fontLoaded = false;

function loadFont(): void {
  if (fontLoaded) return;
  if (GlobalFonts.registerFromPath(FONT_PATH, FONT_FAMILY) === null) {
    throw new Error(`Could not load the GIF font ${FONT_PATH}`);
  }
  fontLoaded = true;
}

/** The donation GIF: 92 frames at 20 fps, looping, one 256-colour palette. CPU-heavy: ~0.5–1 s. */
export function renderDonationGif(opts: DonationGifOptions): Uint8Array {
  loadFont();
  const draw = createScene(opts);
  const canvas = createCanvas(GIF_WIDTH, GIF_HEIGHT);
  const ctx = canvas.getContext('2d');
  const frames: Uint8Array[] = [];
  for (let i = 0; i < GIF_FRAMES; i++) {
    ctx.save();
    draw(ctx, i / GIF_FPS);
    ctx.restore();
    frames.push(new Uint8Array(ctx.getImageData(0, 0, GIF_WIDTH, GIF_HEIGHT).data));
  }
  const frameBytes = GIF_WIDTH * GIF_HEIGHT * 4;
  const picks = frames.filter((_, i) => i % PALETTE_SAMPLE_EVERY === 0);
  const sample = new Uint8Array(picks.length * frameBytes);
  picks.forEach((f, i) => sample.set(f, i * frameBytes));
  const palette = quantize(sample, 256);
  const gif = GIFEncoder();
  const delay = 1000 / GIF_FPS;
  frames.forEach((f, i) => {
    const index = applyPalette(f, palette);
    gif.writeFrame(index, GIF_WIDTH, GIF_HEIGHT, i === 0 ? { palette, delay, repeat: 0 } : { delay });
  });
  gif.finish();
  return gif.bytes();
}
