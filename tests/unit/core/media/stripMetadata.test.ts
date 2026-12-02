import { describe, expect, it } from 'vitest';
import { detectImage } from '../../../../src/core/media/imageType.ts';
import {
  ImageError,
  jpegOrientation,
  stripJpeg,
  stripMetadata,
  stripPng,
  stripWebp,
} from '../../../../src/core/media/stripMetadata.ts';
import {
  bytesOf,
  concat,
  exifTiff,
  gif,
  gifExt,
  gifFrame,
  jpegWithGps,
  pngChunk,
  pngWithText,
  progressiveJpeg,
  seg,
  webpWithExif,
} from '../../../fixtures/images.ts';

const text = (b: Uint8Array) => Buffer.from(b).toString('latin1');

describe('stripMetadata', () => {
  it('takes from a JPEG the GPS, the XMP, the comment, MPF and the image after the end, and keeps the orientation', () => {
    const out = stripJpeg(jpegWithGps({ trailingImage: true }));
    const t = text(out);
    for (const gone of ['GPS', 'xmpmeta', 'taken at home', 'MPF']) expect(t).not.toContain(gone);
    expect(t).toContain('JFIF');
    expect(t).toContain('ICC_PROFILE');
    expect(t.split('\xff\xd8')).toHaveLength(2); // one image
    expect([...out.slice(-2)]).toEqual([0xff, 0xd9]);
    const exif = t.indexOf('Exif\0\0');
    expect(exif).toBeGreaterThan(t.indexOf('JFIF'));
    expect(jpegOrientation(out.subarray(exif + 6))).toBe(6);
    expect(detectImage(out)).toBe('image/jpeg');
  });

  it('writes no EXIF at all for an upright photo', () => {
    expect(text(stripJpeg(jpegWithGps({ orientation: 1 })))).not.toContain('Exif');
  });

  it('takes from a PNG the text chunks, eXIf and what follows IEND', () => {
    const t = text(stripPng(pngWithText()));
    for (const gone of ['GPS', 'xmpmeta', 'eXIf', 'tEXt', 'after the end']) expect(t).not.toContain(gone);
    expect(t).toContain('IHDR');
    expect(t).toContain('IDAT');
    expect(t.endsWith('IEND\xaeB`\x82')).toBe(true);
  });

  it('takes from a WebP the EXIF and XMP chunks and their flags, and fixes the size of RIFF', () => {
    const out = stripWebp(webpWithExif());
    const t = text(out);
    for (const gone of ['EXIF', 'XMP ', 'GPS']) expect(t).not.toContain(gone);
    expect(new DataView(out.buffer, out.byteOffset).getUint32(4, true)).toBe(out.length - 8);
    expect(out[20]! & 0x0c).toBe(0);
    expect(out[20]! & 0x20).toBe(0x20);
  });

  it('leaves a plain GIF as it is and refuses a broken file', () => {
    const gif = new TextEncoder().encode('GIF89a\x01\x00\x01\x00\x00\x00\x00;');
    expect(stripMetadata(gif, 'image/gif')).toEqual(gif);
    expect(() => stripJpeg(jpegWithGps().subarray(0, 40))).toThrow(ImageError);
    expect(() => stripPng(pngWithText().subarray(0, 30))).toThrow(ImageError);
  });
});

describe('stripMetadata on hostile input', () => {
  it('refuses a file of the wrong type for each stripper', () => {
    expect(() => stripJpeg(pngWithText())).toThrow(ImageError);
    expect(() => stripPng(jpegWithGps())).toThrow(ImageError);
    expect(() => stripWebp(jpegWithGps())).toThrow(ImageError);
  });

  it('refuses a JPEG whose scan has no end, with a segment length that overruns, or a zero length', () => {
    const j = jpegWithGps();
    expect(() => stripJpeg(j.subarray(0, j.length - 2))).toThrow(ImageError);
    const overrun = j.slice();
    overrun[4] = 0xff;
    overrun[5] = 0xff;
    expect(() => stripJpeg(overrun)).toThrow(ImageError);
    const zero = j.slice();
    zero[4] = 0;
    zero[5] = 0;
    expect(() => stripJpeg(zero)).toThrow(ImageError);
    expect(() => stripJpeg(new Uint8Array([0xff, 0xd8, 0xff]))).toThrow(ImageError);
  });

  it('stops on a scan with a bogus segment length instead of looping', () => {
    const j = jpegWithGps();
    const bad = concat([j.subarray(0, j.length - 2), new Uint8Array([0xff, 0xe0, 0x00, 0x00, 0x01])]);
    expect(() => stripJpeg(bad)).toThrow(ImageError);
    const huge = concat([j.subarray(0, j.length - 2), new Uint8Array([0xff, 0xe0, 0xff, 0xff, 0x01, 0x02])]);
    expect(() => stripJpeg(huge)).toThrow(ImageError);
  });

  it('survives every truncation of a JPEG, a PNG and a WebP without anything but ImageError', () => {
    for (const [file, strip] of [
      [jpegWithGps({ trailingImage: true }), stripJpeg],
      [pngWithText(), stripPng],
      [webpWithExif(), stripWebp],
    ] as const) {
      for (let n = 0; n < file.length; n++) {
        try {
          strip(file.subarray(0, n));
        } catch (error) {
          expect(error).toBeInstanceOf(ImageError);
        }
      }
    }
  });

  it('refuses a PNG chunk that declares 4 GB, without allocating it', () => {
    const png = pngWithText();
    const huge = png.slice(0, 33);
    const bad = concat([huge, new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x49, 0x44, 0x41, 0x54, 0, 0, 0, 0])]);
    expect(() => stripPng(bad)).toThrow(ImageError);
  });

  it('refuses a PNG with no IEND', () => {
    const png = pngWithText();
    const noEnd = concat([png.subarray(0, 33), pngChunk('IDAT', new Uint8Array(3))]);
    expect(() => stripPng(noEnd)).toThrow(ImageError);
  });

  it('refuses a WebP chunk that declares more than the file holds, and a RIFF size that is too small', () => {
    const w = webpWithExif().slice();
    new DataView(w.buffer).setUint32(16, 0xffffffff, true); // VP8X size
    expect(() => stripWebp(w)).toThrow(ImageError);
    const small = webpWithExif().slice();
    new DataView(small.buffer).setUint32(4, 0, true);
    expect(() => stripWebp(small)).toThrow(ImageError);
  });

  it('does not read past the end for an EXIF with an IFD offset or entry count out of range', () => {
    const tiff = new Uint8Array(12);
    tiff.set([0x4d, 0x4d, 0, 42, 0xff, 0xff, 0xff, 0xff]);
    expect(jpegOrientation(tiff)).toBeNull();
    const many = new Uint8Array(12);
    many.set([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0xff, 0xff]);
    expect(jpegOrientation(many)).toBeNull();
    expect(jpegOrientation(new Uint8Array(3))).toBeNull();
    expect(jpegOrientation(new Uint8Array(16))).toBeNull();
  });

  it('drops an orientation that is out of range instead of copying it', () => {
    expect(text(stripJpeg(jpegWithGps({ orientation: 9 })))).not.toContain('Exif');
  });
});

describe('stripMetadata keeps only the needed blocks (fix round 1)', () => {
  const SOI = new Uint8Array([0xff, 0xd8]);
  const EOI = new Uint8Array([0xff, 0xd9]);
  const DQT = seg(0xdb, new Uint8Array(65));
  const SOS = seg(0xda, new Uint8Array(10));
  const scan = new Uint8Array([0x12, 0xff, 0x00, 0x34, 0x56]);
  const JFIF = seg(0xe0, bytesOf('JFIF\0\x01\x02\0\0\x01\0\x01\0\0'));
  const leaks = /GPS|DEVICE|taken at home|secret|IPTC/;

  it('removes every APPn and COM that is not JFIF, ICC or Adobe, wherever they are', () => {
    const j = concat([
      SOI,
      JFIF,
      seg(0xe3, concat([bytesOf('Meta\0\0'), exifTiff(6)])),
      seg(0xe4, concat([bytesOf('Exif\0\0'), exifTiff(6)])),
      seg(0xe5, bytesOf('ssuniqueid\0DEVICE-1')),
      seg(0xe6, bytesOf('GoPro\0GPS5 45.1N')),
      seg(0xeb, bytesOf('JUMBF stds.exif GPS')),
      seg(0xec, bytesOf('Ducky\0taken at home')),
      seg(0xe2, bytesOf('FPXR\0secret')),
      seg(0xed, bytesOf('Photoshop 3.0\0IPTC')),
      seg(0xe0, bytesOf('Other\0GPS')),
      seg(0xe2, bytesOf('ICC_PROFILE\0\x01\x01colors')),
      seg(0xee, bytesOf('Adobe\0\x64\0\0\0\0\x01')),
      DQT,
      SOS,
      scan,
      seg(0xe1, concat([bytesOf('Exif\0\0'), exifTiff(6)])),
      seg(0xfe, bytesOf('taken at home')),
      SOS,
      scan,
      EOI,
    ]);
    const out = stripJpeg(j);
    const t = text(out);
    expect(t).not.toMatch(leaks);
    expect(t).toContain('ICC_PROFILE\0');
    expect(t).toContain('Adobe');
    expect(t).toContain('JFIF\0');
    expect(t.split('\xff\xda')).toHaveLength(3); // both scans stay
    expect(jpegOrientation(out.subarray(t.indexOf('Exif\0\0') + 6))).toBe(6);
    expect([...out.slice(-2)]).toEqual([0xff, 0xd9]);
  });

  it('reads the orientation from the first EXIF that has it', () => {
    const noOrientation = exifTiff(6).slice();
    new DataView(noOrientation.buffer).setUint16(10, 0x010f);
    const j = concat([
      SOI,
      JFIF,
      seg(0xe1, concat([bytesOf('Exif\0\0'), noOrientation])),
      seg(0xe1, concat([bytesOf('Exif\0\0'), exifTiff(8)])),
      DQT,
      SOS,
      scan,
      EOI,
    ]);
    const out = stripJpeg(j);
    expect(jpegOrientation(out.subarray(text(out).indexOf('Exif\0\0') + 6))).toBe(8);
  });

  it('removes from a PNG every chunk that is not needed, and keeps iCCP', () => {
    const png = pngWithText();
    const extra = concat([
      png.subarray(0, 33),
      pngChunk('zTXt', bytesOf('k\0\0GPS')),
      pngChunk('iCCP', bytesOf('icc\0\0colors')),
      pngChunk('caBX', bytesOf('c2pa GPS')),
      pngChunk('tIME', new Uint8Array(7)),
      pngChunk('pHYs', new Uint8Array(9)),
      pngChunk('IDAT', new Uint8Array(3)),
      pngChunk('IEND', new Uint8Array(0)),
    ]);
    const t = text(stripPng(extra));
    for (const gone of ['zTXt', 'caBX', 'tIME', 'GPS']) expect(t).not.toContain(gone);
    for (const kept of ['IHDR', 'iCCP', 'colors', 'pHYs', 'IDAT', 'IEND']) expect(t).toContain(kept);
  });

  it('keeps ICCP as a chunk in a WebP, drops unknown chunks, and refuses a WebP without image data', () => {
    const out = stripWebp(webpWithExif());
    expect(text(out)).toContain('ICCP');
    expect(text(out)).toContain('colors');
    const unknown = webpWithExif().slice();
    unknown.set(bytesOf('JUNK'), 12 + 18); // the ICCP chunk header becomes an unknown one
    expect(text(stripWebp(unknown))).not.toContain('JUNK');
    const noImage = webpWithExif().slice();
    noImage.set(bytesOf('JUNK'), 12 + 18 + 14); // the VP8 chunk
    expect(() => stripWebp(noImage)).toThrow(ImageError);
  });

  it('keeps every scan and table of a real progressive JPEG, byte for byte', () => {
    const original = progressiveJpeg();
    const withGps = concat([
      original.subarray(0, 2),
      seg(0xe1, concat([bytesOf('Exif\0\0'), exifTiff(6)])),
      original.subarray(2),
    ]);
    const out = stripJpeg(withGps);
    const t = text(out);
    expect(t).not.toContain('GPS45N12');
    expect(t).toContain('\xff\xc2'); // the frame of a progressive file
    expect(t.split('\xff\xda')).toHaveLength(11); // its ten scans
    // From the first table to the end the file is the one the encoder wrote: what draws the picture is untouched.
    const fromTables = (s: string) => s.slice(s.indexOf('\xff\xdb'));
    expect(fromTables(t)).toBe(fromTables(text(original)));
    expect(jpegOrientation(out.subarray(t.indexOf('Exif\0\0') + 6))).toBe(6);
  });

  describe('GIF', () => {
    const netscape = gifExt(0xff, bytesOf('NETSCAPE2.0'), new Uint8Array([1, 0, 0]));
    const xmp = gifExt(0xff, bytesOf('XMP DataXMP'), bytesOf('<x:xmpmeta>GPSLatitude</x:xmpmeta>'));
    const comment = gifExt(0xfe, bytesOf('taken at home'));
    const gce = gifExt(0xf9, new Uint8Array([4, 10, 0, 0]));

    it('drops the XMP and the comment, and what follows the trailer', () => {
      const src = concat([gif([xmp, comment, gce, gifFrame()]), bytesOf('after GPS')]);
      const out = stripMetadata(src, 'image/gif');
      const t = text(out);
      expect(t).not.toMatch(/GPS|taken at home|XMP Data|after/);
      expect(t).toContain('GIF89a');
      expect(out[out.length - 1]).toBe(0x3b);
      expect(detectImage(out)).toBe('image/gif');
    });

    it('keeps the loop of an animation and the data of its frames', () => {
      const src = gif([netscape, comment, gce, gifFrame(), gce, gifFrame()]);
      const out = stripMetadata(src, 'image/gif');
      expect([...out]).toEqual([...gif([netscape, gce, gifFrame(), gce, gifFrame()])]);
    });

    it('refuses a truncated GIF at every length, and one with no trailer', () => {
      const src = gif([netscape, gce, gifFrame()]);
      for (let n = 0; n < src.length - 1; n++) {
        expect(() => stripMetadata(src.subarray(0, n), 'image/gif'), `length ${n}`).toThrow(ImageError);
      }
      expect(() => stripMetadata(gif([gifFrame()], false), 'image/gif')).toThrow(ImageError);
    });
  });

  it('checks the type for a GIF too', () => {
    expect(() => stripMetadata(jpegWithGps(), 'image/gif')).toThrow(ImageError);
    expect(() => stripMetadata(jpegWithGps(), 'image/png')).toThrow(ImageError);
  });

  it('refuses files with more blocks than a real image has', () => {
    const many = concat([
      SOI,
      JFIF,
      ...Array.from({ length: 1100 }, () => seg(0xe5, new Uint8Array(1))),
      DQT,
      SOS,
      scan,
      EOI,
    ]);
    expect(() => stripJpeg(many)).toThrow(/too many JPEG segments/);
    const png = pngWithText();
    const bigPng = concat([
      png.subarray(0, 33),
      ...Array.from({ length: 70000 }, () => pngChunk('tEXt', new Uint8Array(0))),
      pngChunk('IEND', new Uint8Array(0)),
    ]);
    expect(() => stripPng(bigPng)).toThrow(/too many PNG chunks/);
    const w = webpWithExif();
    const chunks = Array.from({ length: 70000 }, () => new Uint8Array([0x4a, 0x55, 0x4e, 0x4b, 0, 0, 0, 0]));
    const body = concat([w.subarray(8, 12 + 18 + 14 + 20), ...chunks]);
    const head = new Uint8Array(8);
    head.set(bytesOf('RIFF'));
    new DataView(head.buffer).setUint32(4, body.length, true);
    expect(() => stripWebp(concat([head, body]))).toThrow(/too many WebP chunks/);
    const blocks = Array.from({ length: 70000 }, () => gifExt(0xfe));
    expect(() => stripMetadata(gif(blocks), 'image/gif')).toThrow(/too many GIF blocks/);
  });

  it('drops the reserved markers that no decoder needs', () => {
    const j = concat([
      SOI,
      JFIF,
      seg(0xf1, bytesOf('GPS secret')),
      seg(0xf7, bytesOf('GPS JPG7')),
      seg(0xde, bytesOf('GPS')),
      seg(0xc8, bytesOf('GPS')),
      DQT,
      SOS,
      scan,
      EOI,
    ]);
    const out = stripJpeg(j);
    expect(text(out)).not.toContain('GPS');
    expect(text(out)).toContain('\xff\xdb');
    expect(text(out)).toContain('\xff\xda');
  });

  it('rewrites JFIF without its thumbnail', () => {
    const header = bytesOf('JFIF\0\x01\x02\0\0\x01\0\x01\x02\x02');
    const j = concat([SOI, seg(0xe0, concat([header, bytesOf('GPSGPSGPSGPS')])), DQT, SOS, scan, EOI]);
    const out = stripJpeg(j);
    expect(text(out)).not.toContain('GPS');
    expect([...out.subarray(2, 4 + 16)]).toEqual([
      ...seg(0xe0, concat([header.subarray(0, 12), new Uint8Array([0, 0])])),
    ]);
  });
});
