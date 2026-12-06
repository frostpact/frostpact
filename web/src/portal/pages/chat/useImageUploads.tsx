import { useEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { uploadImage } from '@portal/api/chat';
import { useT } from '@portal/i18n';
import { portalErrorText } from '@portal/lib/errors';

export const MAX_IMAGES = 4;
export const MAX_BYTES = 8 * 1024 * 1024;

export interface PickedImage {
  key: number;
  name: string;
  previewUrl: string;
  /** Null while it uploads. */
  uploadId: string | null;
  controller: AbortController;
}

/**
 * Up to `max` images (4 by default, each up to `maxBytes`, 8 MB by default) that upload as soon as they are chosen, for a place (a channel, a post) or a forum (a new post). A
 * failure drops only that image and says so with `onError` (null clears it). The previews and the uploads still running
 * go with the component.
 */
export function useImageUploads(
  placeId: string,
  onError: (text: string | null) => void,
  opts: { max?: number; maxBytes?: number } = {},
) {
  const t = useT();
  const max = opts.max ?? MAX_IMAGES;
  const maxBytes = opts.maxBytes ?? MAX_BYTES;
  const [images, setImages] = useState<PickedImage[]>([]);
  const counter = useRef(0);
  const live = useRef<PickedImage[]>([]);
  useEffect(() => {
    live.current = images;
  });
  useEffect(
    () => () => {
      for (const image of live.current) {
        image.controller.abort();
        URL.revokeObjectURL(image.previewUrl);
      }
    },
    [],
  );

  function remove(image: PickedImage) {
    image.controller.abort();
    URL.revokeObjectURL(image.previewUrl);
    setImages((all) => all.filter((i) => i.key !== image.key));
  }

  function add(files: FileList | null) {
    if (!files) return;
    onError(null);
    let room = max - images.length;
    const all = Array.from(files);
    if (all.length > room) onError(t('chat.tooManyImages', { max }));
    for (const file of all) {
      if (room <= 0) break;
      if (file.size > maxBytes) {
        onError(t('upload.tooBig', { max: Math.round((maxBytes / 1024 / 1024) * 100) / 100 }));
        continue;
      }
      room--;
      const image: PickedImage = {
        key: counter.current++,
        name: file.name,
        previewUrl: URL.createObjectURL(file),
        uploadId: null,
        controller: new AbortController(),
      };
      setImages((all) => [...all, image]);
      uploadImage(placeId, file, image.controller.signal).then(
        (upload) =>
          setImages((all) => all.map((i) => (i.key === image.key ? { ...i, uploadId: upload.id } : i))),
        (err: unknown) => {
          if (image.controller.signal.aborted) return;
          // The text stays; only this image goes.
          URL.revokeObjectURL(image.previewUrl);
          setImages((all) => all.filter((i) => i.key !== image.key));
          onError(portalErrorText(err, t));
        },
      );
    }
  }

  /** After a send: the previews go; the uploads belong to the message now. */
  function clear() {
    for (const image of live.current) URL.revokeObjectURL(image.previewUrl);
    setImages([]);
  }

  return {
    images,
    uploading: images.some((i) => i.uploadId === null),
    ready: images.filter((i) => i.uploadId !== null),
    add,
    remove,
    clear,
  };
}

/** The previews of the images chosen, each with its upload spinner and its Remove. */
export function PickedImages({
  images,
  onRemove,
}: {
  images: readonly PickedImage[];
  onRemove: (image: PickedImage) => void;
}) {
  const t = useT();
  if (images.length === 0) return null;
  return (
    <ul className="flex gap-2 overflow-x-auto px-4 pt-2">
      {images.map((image) => (
        <li key={image.key} className="relative h-16 w-16 shrink-0">
          <img src={image.previewUrl} alt={image.name} className="h-16 w-16 rounded-lg object-cover" />
          {image.uploadId === null && (
            <span
              role="status"
              aria-label={t('chat.uploading')}
              className="absolute inset-0 grid place-items-center rounded-lg bg-black/40"
            >
              <Loader2 size={20} className="animate-spin text-white" aria-hidden="true" />
            </span>
          )}
          <button
            type="button"
            aria-label={`${t('chat.removeImage')}: ${image.name}`}
            className="absolute -top-1 -right-1 rounded-full bg-ink p-0.5 text-white"
            onClick={() => onRemove(image)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}
