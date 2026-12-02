const enc = (s: string) => new TextEncoder().encode(s);

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const segment = (marker: number, payload: Uint8Array) =>
  concat([new Uint8Array([0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload]);

/** A TIFF (big endian) with IFD0 = Orientation and a pointer to a GPS IFD that holds the text "GPS45N12". */
export function exifTiff(orientation: number): Uint8Array {
  const b = new Uint8Array(8 + 2 + 2 * 12 + 4 + 2 + 12 + 4 + 8);
  const v = new DataView(b.buffer);
  b.set([0x4d, 0x4d]);
  v.setUint16(2, 42);
  v.setUint32(4, 8);
  v.setUint16(8, 2);
  v.setUint16(10, 0x0112); // Orientation, SHORT, 1
  v.setUint16(12, 3);
  v.setUint32(14, 1);
  v.setUint16(18, orientation);
  v.setUint16(22, 0x8825); // GPSInfo, LONG, 1: the offset of the GPS IFD
  v.setUint16(24, 4);
  v.setUint32(26, 1);
  v.setUint32(30, 38);
  v.setUint32(34, 0);
  v.setUint16(38, 1);
  v.setUint16(40, 0x0002); // GPSLatitude, RATIONAL: the bytes at 54
  v.setUint16(42, 5);
  v.setUint32(44, 1);
  v.setUint32(48, 54);
  v.setUint32(52, 0);
  b.set(enc('GPS45N12'), 54);
  return b;
}

/** A JPEG as a phone writes it: EXIF with GPS, XMP, ICC, MPF, a comment, a scan with stuffing and a restart marker. */
export function jpegWithGps(opts: { orientation?: number; trailingImage?: boolean } = {}): Uint8Array {
  const main = concat([
    new Uint8Array([0xff, 0xd8]),
    segment(0xe0, enc('JFIF\0\x01\x02\0\0\x01\0\x01\0\0')),
    segment(0xe1, concat([enc('Exif\0\0'), exifTiff(opts.orientation ?? 6)])),
    segment(0xe1, enc('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPSLatitude</x:xmpmeta>')),
    segment(0xe2, enc('ICC_PROFILE\0\x01\x01colors')),
    segment(0xe2, enc('MPF\0offsets')),
    segment(0xfe, enc('taken at home')),
    segment(0xdb, new Uint8Array(65)),
    segment(0xda, new Uint8Array(10)),
    new Uint8Array([0x12, 0xff, 0x00, 0x34, 0xff, 0xd3, 0x56]),
    new Uint8Array([0xff, 0xd9]),
  ]);
  if (!opts.trailingImage) return main;
  // The second image of MPF (Samsung, iPhone), after the end of the first one, with its own EXIF.
  const second = concat([
    new Uint8Array([0xff, 0xd8]),
    segment(0xe1, concat([enc('Exif\0\0'), exifTiff(1)])),
    new Uint8Array([0xff, 0xd9]),
  ]);
  return concat([main, second]);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const body = concat([enc(type), data]);
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  out.set(body, 4);
  v.setUint32(8 + data.length, crc32(body));
  return out;
}

/** A 1x1 PNG with tEXt, iTXt (XMP), eXIf and tIME chunks, and a text after IEND. */
export function pngWithText(): Uint8Array {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, 1);
  v.setUint32(4, 1);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('tEXt', enc('Comment\0GPS 45N')),
    pngChunk('iTXt', enc('XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta>GPSLatitude</x:xmpmeta>')),
    pngChunk('eXIf', exifTiff(6)),
    pngChunk('tIME', new Uint8Array(7)),
    pngChunk(
      'IDAT',
      new Uint8Array([0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x00, 0x00, 0x00, 0x04, 0x00, 0x01]),
    ),
    pngChunk('IEND', new Uint8Array(0)),
    enc('after the end'),
  ]);
}

function riffChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + data.length + (data.length % 2));
  out.set(enc(type));
  new DataView(out.buffer).setUint32(4, data.length, true);
  out.set(data, 8);
  return out;
}

/** An extended WebP with ICC, EXIF and XMP chunks and the flags for all three. */
export function webpWithExif(): Uint8Array {
  const vp8x = new Uint8Array(10);
  vp8x[0] = 0x08 | 0x04 | 0x20;
  const body = concat([
    enc('WEBP'),
    riffChunk('VP8X', vp8x),
    riffChunk('ICCP', enc('colors')),
    riffChunk('VP8 ', new Uint8Array(11)),
    riffChunk('EXIF', exifTiff(6)),
    riffChunk('XMP ', enc('<x:xmpmeta>GPS</x:xmpmeta>')),
  ]);
  const head = new Uint8Array(8);
  head.set(enc('RIFF'));
  new DataView(head.buffer).setUint32(4, body.length, true);
  return concat([head, body]);
}

export const seg = (marker: number, payload: Uint8Array) => segment(marker, payload);
export const bytesOf = enc;

/** A GIF block list builder: header, screen descriptor with a 2-color table, then the given blocks and the trailer. */
export function gif(blocks: readonly Uint8Array[], trailer = true): Uint8Array {
  return concat([
    enc('GIF89a'),
    new Uint8Array([1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255]),
    ...blocks,
    new Uint8Array(trailer ? [0x3b] : []),
  ]);
}

export const gifExt = (label: number, ...subBlocks: Uint8Array[]) =>
  concat([
    new Uint8Array([0x21, label]),
    ...subBlocks.map((b) => concat([new Uint8Array([b.length]), b])),
    new Uint8Array([0]),
  ]);

export const gifFrame = () =>
  concat([new Uint8Array([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0]), new Uint8Array(0)]);

/**
 * A real progressive JPEG of 16 x 16 (ImageMagick: `magick -size 16x16 gradient:red-blue -interlace JPEG -quality 75
 * -strip`): JFIF, SOF2 and ten scans, each after its own Huffman tables.
 */
export function progressiveJpeg(): Uint8Array {
  return Uint8Array.from(
    Buffer.from(
      [
        '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAx',
        'NDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIy',
        'MjIyMjIyMjL/wgARCAAQABADASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAAQG/8QAFAEBAAAAAAAAAAAAAAAAAAAABf/a',
        'AAwDAQACEAMQAAABz6Mmv//EABUQAQEAAAAAAAAAAAAAAAAAAAAS/9oACAEBAAEFAqUpT//EABYRAAMAAAAAAAAAAAAAAAAAAAAV',
        'Yf/aAAgBAwEBPwFpT//EABYRAAMAAAAAAAAAAAAAAAAAAAAVYf/aAAgBAgEBPwFRD//EABQQAQAAAAAAAAAAAAAAAAAAACD/2gAI',
        'AQEABj8CH//EABQQAQAAAAAAAAAAAAAAAAAAACD/2gAIAQEAAT8hB//aAAwDAQACAAMAAAAQx//EABQRAQAAAAAAAAAAAAAAAAAA',
        'AAD/2gAIAQMBAT8QH//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8QH//EABUQAQEAAAAAAAAAAAAAAAAAAABx/9oACAEB',
        'AAE/ELWpT//Z',
      ].join(''),
      'base64',
    ),
  );
}
