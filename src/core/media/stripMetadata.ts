import { detectImage, type ImageType } from './imageType.ts';

/** A file that is not the image it says, or is cut. */
export class ImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageError';
  }
}

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const startsWith = (b: Uint8Array, text: string) =>
  b.length >= text.length && ascii(b, 0, text.length) === text;

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The Orientation of IFD0 of an EXIF TIFF (1–8), or null. */
export function jpegOrientation(tiff: Uint8Array): number | null {
  if (tiff.length < 8) return null;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (!le && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) return null;
  const v = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const ifd = v.getUint32(4, le);
  if (ifd + 2 > tiff.length) return null;
  const count = v.getUint16(ifd, le);
  for (let i = 0; i < count; i++) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > tiff.length) return null;
    if (v.getUint16(at, le) === 0x0112) {
      const value = v.getUint16(at + 8, le);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

/** An APP1 with an EXIF of one entry, the Orientation: the photo keeps its way up and nothing else. */
function orientationSegment(orientation: number): Uint8Array {
  const payload = new Uint8Array(6 + 8 + 2 + 12 + 4);
  const v = new DataView(payload.buffer);
  payload.set([0x45, 0x78, 0x69, 0x66, 0, 0]); // "Exif\0\0"
  payload.set([0x49, 0x49], 6); // little endian
  v.setUint16(8, 42, true);
  v.setUint32(10, 8, true); // IFD0 right after the header
  v.setUint16(14, 1, true);
  v.setUint16(16, 0x0112, true);
  v.setUint16(18, 3, true); // SHORT
  v.setUint32(20, 1, true);
  v.setUint16(24, orientation, true);
  v.setUint32(28, 0, true); // no next IFD
  const length = payload.length + 2;
  return concat([new Uint8Array([0xff, 0xe1, length >> 8, length & 0xff]), payload]);
}

/** Real images have a few dozen blocks; more than this is a file built to make the parser work. */
const MAX_SEGMENTS = 1024;
const MAX_CHUNKS = 65536;

/** The end of the entropy-coded data that starts at `from`: the next marker that is not a stuffed byte or a restart. */
function entropyEnd(src: Uint8Array, from: number): number {
  let i = from;
  while (i + 1 < src.length) {
    if (src[i] !== 0xff) {
      i++;
      continue;
    }
    const next = src[i + 1]!;
    if (next === 0xff) {
      i++;
      continue;
    }
    if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
      i += 2;
      continue;
    }
    return i;
  }
  throw new ImageError('the image data of the JPEG has no end');
}

/**
 * Of all the markers only the ones a decoder needs stay: the frame (SOF0–SOF15 but DHT, JPG and DAC), the tables (DHT, DAC,
 * DQT, DRI), DNL and the scan; of the APPn only JFIF, the ICC profile and Adobe's color flag. COM, the other APPn and the
 * reserved or JPGn markers go.
 */
function keepSegment(marker: number, payload: Uint8Array): boolean {
  if (marker === 0xe0) return startsWith(payload, 'JFIF\0');
  if (marker === 0xe2) return startsWith(payload, 'ICC_PROFILE\0');
  if (marker === 0xee) return startsWith(payload, 'Adobe');
  if (marker >= 0xc0 && marker <= 0xcf) return marker !== 0xc8;
  return marker === 0xdb || marker === 0xdd || marker === 0xdc || marker === 0xda;
}

/** The JFIF header alone (14 bytes) with a thumbnail of 0 x 0: the pixels of the thumbnail are not copied. */
function jfifSegment(payload: Uint8Array): Uint8Array {
  if (payload.length < 14) throw new ImageError('a broken JFIF segment');
  const head = payload.slice(0, 14);
  head[12] = 0;
  head[13] = 0;
  return concat([new Uint8Array([0xff, 0xe0, 0, 16]), head]);
}

/**
 * A JPEG rebuilt from the segments that draw it (tables, frame, scans, restart interval, JFIF, ICC, Adobe) and an EXIF
 * with the Orientation only. Every other APPn and COM is dropped, also between the scans of a progressive file, and
 * so is whatever follows EOI (the second images of MPF carry their own EXIF).
 */
export function stripJpeg(src: Uint8Array): Uint8Array {
  if (detectImage(src) !== 'image/jpeg') throw new ImageError('not a JPEG');
  const out: Uint8Array[] = [src.subarray(0, 2)];
  let insertAt = 1;
  let orientation: number | null = null;
  let scans = 0;
  let segments = 0;
  let pos = 2;
  for (;;) {
    if (pos + 2 > src.length || src[pos] !== 0xff) throw new ImageError('a broken JPEG segment');
    const marker = src[pos + 1]!;
    if (marker === 0xff) {
      pos++;
      continue;
    }
    if (marker === 0xd9) {
      if (scans === 0) throw new ImageError('a JPEG without image data');
      out.push(src.subarray(pos, pos + 2));
      break;
    }
    if (++segments > MAX_SEGMENTS) throw new ImageError('too many JPEG segments');
    if (pos + 4 > src.length) throw new ImageError('a broken JPEG segment');
    const length = (src[pos + 2]! << 8) | src[pos + 3]!;
    const end = pos + 2 + length;
    if (length < 2 || end > src.length) throw new ImageError('a broken JPEG segment');
    const payload = src.subarray(pos + 4, end);
    if (marker === 0xe1 && startsWith(payload, 'Exif\0\0'))
      orientation ??= jpegOrientation(payload.subarray(6));
    if (keepSegment(marker, payload)) {
      out.push(marker === 0xe0 ? jfifSegment(payload) : src.subarray(pos, end));
      if (marker === 0xe0) insertAt = out.length;
    }
    pos = end;
    if (marker === 0xda) {
      scans++;
      const dataEnd = entropyEnd(src, end);
      out.push(src.subarray(end, dataEnd));
      pos = dataEnd;
    }
  }
  if (orientation !== null && orientation !== 1) out.splice(insertAt, 0, orientationSegment(orientation));
  return concat(out);
}

/** The chunks that draw the picture; text, XMP, eXIf, tIME, C2PA (caBX) and everything unknown go. */
const PNG_KEEP = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'iCCP',
  'sBIT',
  'bKGD',
  'pHYs',
  'cICP',
  'acTL',
  'fcTL',
  'fdAT',
]);

/** A PNG with only the chunks that draw it, and without anything after IEND. */
export function stripPng(src: Uint8Array): Uint8Array {
  if (detectImage(src) !== 'image/png') throw new ImageError('not a PNG');
  const v = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const out: Uint8Array[] = [src.subarray(0, 8)];
  let pos = 8;
  let chunks = 0;
  while (pos + 12 <= src.length) {
    if (++chunks > MAX_CHUNKS) throw new ImageError('too many PNG chunks');
    const length = v.getUint32(pos);
    const type = ascii(src, pos + 4, 4);
    const end = pos + 12 + length;
    if (end > src.length) break;
    if (PNG_KEEP.has(type)) out.push(src.subarray(pos, end));
    pos = end;
    if (type === 'IEND') return concat(out);
  }
  throw new ImageError('a PNG without its end');
}

const WEBP_KEEP = new Set(['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
const WEBP_IMAGE = new Set(['VP8 ', 'VP8L', 'ANMF']);

/** A WebP with only the chunks that draw it, the EXIF and XMP flags off in VP8X, and the size of RIFF written again. */
export function stripWebp(src: Uint8Array): Uint8Array {
  if (detectImage(src) !== 'image/webp') throw new ImageError('not a WebP');
  const v = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const riffEnd = Math.min(src.length, 8 + v.getUint32(4, true));
  const chunks: Uint8Array[] = [];
  let hasImage = false;
  let count = 0;
  let pos = 12;
  while (pos + 8 <= riffEnd) {
    if (++count > MAX_CHUNKS) throw new ImageError('too many WebP chunks');
    const type = ascii(src, pos, 4);
    const size = v.getUint32(pos + 4, true);
    if (pos + 8 + size > riffEnd) throw new ImageError('a broken WebP chunk');
    const end = Math.min(riffEnd, pos + 8 + size + (size % 2));
    if (type === 'VP8X') {
      const copy = src.slice(pos, end);
      copy[8] = copy[8]! & ~0x0c;
      chunks.push(copy);
    } else if (WEBP_KEEP.has(type)) {
      chunks.push(src.subarray(pos, end));
    }
    if (WEBP_IMAGE.has(type)) hasImage = true;
    pos = end;
  }
  if (!hasImage) throw new ImageError('a WebP without image data');
  const body = concat(chunks);
  const head = src.slice(0, 12);
  new DataView(head.buffer).setUint32(4, 4 + body.length, true);
  return concat([head, body]);
}

/** The end of a run of data sub-blocks that starts at `at`, after its zero-length terminator. */
function subBlocksEnd(src: Uint8Array, at: number): number {
  let i = at;
  for (;;) {
    if (i >= src.length) throw new ImageError('a broken GIF block');
    const size = src[i]!;
    i += 1 + size;
    if (size === 0) return i;
  }
}

/**
 * A GIF with the header, the screen and the images (and their control blocks, and the loop of an animation), without
 * comments, XMP and other application extensions, and without anything after the trailer. Plain Text extensions stay: they
 * are drawn on the picture.
 */
export function stripGif(src: Uint8Array): Uint8Array {
  if (detectImage(src) !== 'image/gif') throw new ImageError('not a GIF');
  if (src.length < 13) throw new ImageError('a broken GIF');
  let pos = 13;
  if (src[10]! & 0x80) pos += 3 << ((src[10]! & 7) + 1);
  const out: Uint8Array[] = [src.subarray(0, pos)];
  let blocks = 0;
  while (pos < src.length) {
    if (++blocks > MAX_CHUNKS) throw new ImageError('too many GIF blocks');
    const kind = src[pos]!;
    if (kind === 0x3b) {
      out.push(src.subarray(pos, pos + 1));
      return concat(out);
    }
    if (kind === 0x2c) {
      if (pos + 10 > src.length) throw new ImageError('a broken GIF block');
      let at = pos + 10;
      if (src[pos + 9]! & 0x80) at += 3 << ((src[pos + 9]! & 7) + 1);
      at = subBlocksEnd(src, at + 1); // + the LZW minimum code size
      out.push(src.subarray(pos, at));
      pos = at;
    } else if (kind === 0x21) {
      if (pos + 2 > src.length) throw new ImageError('a broken GIF block');
      const label = src[pos + 1]!;
      const end = subBlocksEnd(src, pos + 2);
      let keep = label === 0xf9 || label === 0x01;
      if (label === 0xff) {
        const id = src[pos + 2] === 11 ? ascii(src, pos + 3, 11) : '';
        keep = id === 'NETSCAPE2.0' || id === 'ANIMEXTS1.0';
      }
      if (keep) out.push(src.subarray(pos, end));
      pos = end;
    } else {
      throw new ImageError('a broken GIF block');
    }
  }
  throw new ImageError('a GIF without its trailer');
}

/** The image with only the blocks that draw it: no EXIF, XMP, IPTC, comment or anything else that can say where and when it was taken. */
export function stripMetadata(bytes: Uint8Array, type: ImageType): Uint8Array {
  if (detectImage(bytes) !== type) throw new ImageError(`not a ${type}`);
  switch (type) {
    case 'image/jpeg':
      return stripJpeg(bytes);
    case 'image/png':
      return stripPng(bytes);
    case 'image/webp':
      return stripWebp(bytes);
    case 'image/gif':
      return stripGif(bytes);
  }
}
