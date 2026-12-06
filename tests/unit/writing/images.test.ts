import { describe, expect, it } from 'vitest';
import { imageOf, MAX_IMAGE_BYTES } from '../../../src/modules/writing/images.ts';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
const png = (size: number) => {
  const data = new Uint8Array(size);
  data.set(PNG);
  return data;
};

describe('imageOf', () => {
  it('takes an image the API reads, by its bytes', () => {
    expect(imageOf(png(100))).toMatchObject({ mediaType: 'image/png' });
  });

  it('refuses an image too large for the API in base64, and what is not an image', () => {
    expect(imageOf(png(MAX_IMAGE_BYTES + 1))).toBe('too_big');
    expect(imageOf(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]))).toBe(
      'unsupported',
    );
  });

  it('keeps the base64 of the largest image within 5 MB', () => {
    expect(Math.ceil(MAX_IMAGE_BYTES / 3) * 4).toBeLessThanOrEqual(5 * 1024 * 1024);
  });
});
