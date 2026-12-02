import { describe, expect, it } from 'vitest';
import { detectImage, IMAGE_EXTENSIONS } from '../../../../src/core/media/imageType.ts';

const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

describe('detectImage', () => {
  it('recognises JPEG, PNG, GIF and WebP from the first bytes', () => {
    expect(detectImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectImage(bytes('\x89PNG\r\n\x1a\n'))).toBe('image/png');
    expect(detectImage(bytes('GIF87a'))).toBe('image/gif');
    expect(detectImage(bytes('GIF89a'))).toBe('image/gif');
    expect(detectImage(bytes('RIFF\x10\0\0\0WEBPVP8 '))).toBe('image/webp');
  });

  it('gives null for anything else', () => {
    expect(detectImage(bytes('%PDF-1.7'))).toBeNull();
    expect(detectImage(bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(detectImage(bytes('<html><body>'))).toBeNull();
    expect(detectImage(new Uint8Array(0))).toBeNull();
    expect(detectImage(bytes('RIFF\x10\0\0\0WAVEfmt '))).toBeNull();
  });

  it('gives null for a prefix that is too short', () => {
    expect(detectImage(new Uint8Array([0xff, 0xd8]))).toBeNull();
    expect(detectImage(bytes('\x89PNG'))).toBeNull();
    expect(detectImage(bytes('RIFF\0\0\0\0WEB'))).toBeNull();
  });

  it('has an extension for every type', () => {
    expect(IMAGE_EXTENSIONS).toEqual({
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/gif': 'gif',
    });
  });
});
