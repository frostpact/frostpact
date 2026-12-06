import type { WritingImage } from '../../adapters/writing.ts';
import { detectImage } from '../../core/media/imageType.ts';
import { writingStrings } from './strings.ts';

/** 3.75 MiB: 5 MiB once in base64, the most the API takes for one image. */
export const MAX_IMAGE_BYTES = 3_932_160;
/** Screenshots of one request: the portal takes 5, the form of /draft 3 (the options of the command). */
export const MAX_PORTAL_IMAGES = 5;
export const MAX_DRAFT_IMAGES = 3;

/** An image the model can read, by its bytes (never the name or the type a client claims). */
export function imageOf(data: Uint8Array): WritingImage | 'too_big' | 'unsupported' {
  if (data.byteLength > MAX_IMAGE_BYTES) return 'too_big';
  const mediaType = detectImage(data);
  if (mediaType === null) return 'unsupported';
  return { mediaType, data };
}

/** The hosts of the attachments of Discord: nothing else is fetched. */
const DISCORD_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const ACCEPTED = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export class ImageTooBigError extends Error {}

/** Why an attachment of /draft cannot go to the assistant, from what Discord says of it (checked again on the bytes). */
export function attachmentRefusal(
  a: { name: string; contentType: string | null; size: number },
  n: number,
): string | null {
  if (!ACCEPTED.has((a.contentType ?? '').split(';')[0]?.trim() ?? '')) return writingStrings.imageType(n);
  if (a.size > MAX_IMAGE_BYTES) return writingStrings.imageTooBig(n);
  return null;
}

/** The bytes of an attachment of Discord, at most MAX_IMAGE_BYTES, counted as they come (the header is not trusted). */
export async function downloadImage(url: string, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  const parsed = new URL(url);
  if (
    parsed.protocol !== 'https:' ||
    !DISCORD_HOSTS.has(parsed.hostname) ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    throw new Error('not an attachment of Discord');
  }
  const res = await fetchImpl(parsed, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (!res.ok || !res.body) throw new Error(`attachment: HTTP ${res.status}`);
  if (Number(res.headers.get('content-length') ?? 0) > MAX_IMAGE_BYTES) throw new ImageTooBigError();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_IMAGE_BYTES) {
      await reader.cancel();
      throw new ImageTooBigError();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
