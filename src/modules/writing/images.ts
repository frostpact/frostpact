import type { WritingImage } from '../../adapters/writing.ts';
import { detectImage } from '../../core/media/imageType.ts';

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
