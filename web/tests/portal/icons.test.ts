import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const portal = (name: string) => readFileSync(new URL(`../../public/portal/${name}`, import.meta.url));

type Rgba = [number, number, number, number];

/** Decodes a non-interlaced 8-bit PNG (truecolor, with or without alpha), undoing the row filters. */
function decode(png: Buffer): { size: number; at: (x: number, y: number) => Rgba } {
  const size = png.readUInt32BE(16);
  const colorType = png[25];
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  expect(channels).toBeGreaterThan(0);
  expect(png[24]).toBe(8);
  expect(png[28]).toBe(0);
  const data: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    if (png.subarray(at + 4, at + 8).toString('ascii') === 'IDAT')
      data.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = size * channels;
  const out = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    const filter = raw[y * (stride + 1)]!;
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i]!;
      const a = i >= channels ? out[y * stride + i - channels]! : 0;
      const b = y > 0 ? out[(y - 1) * stride + i]! : 0;
      const c = y > 0 && i >= channels ? out[(y - 1) * stride + i - channels]! : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + i] = (x + add) & 0xff;
    }
  }
  return {
    size,
    at: (x, y) => {
      const o = y * stride + x * channels;
      return [out[o]!, out[o + 1]!, out[o + 2]!, channels === 4 ? out[o + 3]! : 0xff];
    },
  };
}

const hex = ([r, g, b]: Rgba) =>
  '#' +
  [r, g, b]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();

describe('portal icons', () => {
  it.each([
    ['icon-192.png', 192],
    ['icon-512.png', 512],
    ['icon-maskable-512.png', 512],
  ])('%s is a PNG of %i px', (name, size) => {
    const png = portal(name);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.subarray(12, 16).toString('ascii')).toBe('IHDR');
    expect(png.readUInt32BE(16)).toBe(size);
    expect(png.readUInt32BE(20)).toBe(size);
  });

  it('icon-512.png shows the ice-blue shield and has transparent corners', () => {
    const { at } = decode(portal('icon-512.png'));
    expect(hex(at(256, 380))).toBe('#5BC0F2');
    expect(at(256, 380)[3]).toBe(0xff);
    for (const [x, y] of [
      [4, 4],
      [507, 4],
      [4, 507],
      [507, 507],
    ] as const)
      expect(at(x, y)[3]).toBe(0);
  });

  it('icon-maskable-512.png keeps the dark blue outside the safe circle and has opaque corners', () => {
    const { size, at } = decode(portal('icon-maskable-512.png'));
    const centre = (size - 1) / 2;
    let outside = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (Math.hypot(x - centre, y - centre) <= 0.4 * size) continue;
        outside++;
        const px = at(x, y);
        expect(hex(px)).toBe('#0B2E4F');
        expect(px[3]).toBe(0xff);
      }
    }
    expect(outside).toBeGreaterThan(0);
  });

  it('favicon.svg is the logo the icons are made from, without text', () => {
    const favicon = readFileSync(new URL('../../public/favicon.svg', import.meta.url), 'utf8');
    const logo = readFileSync(new URL('../../scripts/icons/logo.svg', import.meta.url), 'utf8');
    expect(favicon).toBe(logo);
    expect(favicon).not.toContain('<text');
  });
});
