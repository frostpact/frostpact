import { describe, expect, it, vi } from 'vitest';
import {
  attachmentRefusal,
  downloadImage,
  ImageTooBigError,
  imageOf,
  MAX_IMAGE_BYTES,
} from '../../../src/modules/writing/images.ts';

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

describe('downloadImage', () => {
  const URL_OK = 'https://cdn.discordapp.com/attachments/1/2/a.png';
  const respond = (
    body: ConstructorParameters<typeof Response>[0],
    status = 200,
    headers: Record<string, string> = {},
  ) => vi.fn(async () => new Response(body, { status, headers }));

  it('fetches nothing that is not an attachment of Discord', async () => {
    const fetchImpl = respond('x');
    await expect(downloadImage('https://example.org/a.png', fetchImpl)).rejects.toThrow();
    await expect(downloadImage('http://cdn.discordapp.com/a.png', fetchImpl)).rejects.toThrow();
    await expect(downloadImage('https://cdn.discordapp.com.evil.org/a.png', fetchImpl)).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses a declared size and a body that grows past the limit', async () => {
    await expect(
      downloadImage(URL_OK, respond('x', 200, { 'content-length': String(MAX_IMAGE_BYTES + 1) })),
    ).rejects.toBeInstanceOf(ImageTooBigError);
    await expect(downloadImage(URL_OK, respond(new Uint8Array(MAX_IMAGE_BYTES + 1)))).rejects.toBeInstanceOf(
      ImageTooBigError,
    );
  });

  it('gives the bytes of a small image, and refuses an error status', async () => {
    expect([...(await downloadImage(URL_OK, respond(new Uint8Array([1, 2, 3]))))]).toEqual([1, 2, 3]);
    await expect(downloadImage(URL_OK, respond('gone', 404))).rejects.toThrow(/HTTP 404/);
  });
});

describe('attachmentRefusal', () => {
  it('numbers the image it refuses by type and by size', () => {
    expect(attachmentRefusal({ name: 'a.png', contentType: 'image/png', size: 10 }, 1)).toBeNull();
    expect(attachmentRefusal({ name: 'a.pdf', contentType: 'application/pdf', size: 10 }, 2)).toBe(
      'Image 2: send a JPG, PNG, WebP or GIF image.',
    );
    expect(attachmentRefusal({ name: 'a', contentType: null, size: 10 }, 1)).toContain('send a JPG');
    expect(attachmentRefusal({ name: 'a.png', contentType: 'image/png', size: MAX_IMAGE_BYTES + 1 }, 3)).toBe(
      'Image 3: an image for the assistant can be up to 3.75 MB.',
    );
  });
});
