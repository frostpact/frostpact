import { useState } from 'react';
import { Paperclip } from 'lucide-react';
import type { PortalAttachment } from '@api/portal';
import { useT } from '@portal/i18n';
import { attachmentAlt, formatBytes, isMediaUrl } from '@portal/lib/chatView';
import ImageViewer from './ImageViewer';

/**
 * The files of a message: images as thumbnails (a tap opens the viewer), the rest as a name and a download. An image is
 * described by its alt text from Discord, else by the name of its file.
 */
export default function Attachments({ attachments }: { attachments: PortalAttachment[] }) {
  const t = useT();
  const [viewing, setViewing] = useState<PortalAttachment | null>(null);
  if (attachments.length === 0) return null;
  return (
    <div className="mt-1 space-y-1">
      {attachments.map((a) => {
        const url = isMediaUrl(a.url) ? a.url : null;
        if (a.image && url !== null) {
          return (
            <button
              key={a.id}
              type="button"
              aria-label={`${t('chat.viewImage')}: ${attachmentAlt(a)}`}
              className="block max-w-full overflow-hidden rounded-lg"
              onClick={() => setViewing(a)}
            >
              <img
                src={url}
                alt={attachmentAlt(a)}
                loading="lazy"
                {...(a.width !== null && a.height !== null && { width: a.width, height: a.height })}
                className="h-auto max-h-72 w-auto max-w-full rounded-lg object-contain"
              />
            </button>
          );
        }
        return (
          <div
            key={a.id}
            className="flex max-w-full items-center gap-2 rounded-lg border border-line bg-surface-muted px-3 py-2 text-sm"
          >
            <Paperclip size={16} aria-hidden="true" className="shrink-0 text-ink-muted" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-ink">{a.name}</span>
              <span className="block text-xs text-ink-muted">
                {formatBytes(a.size)}
                {url === null && ` · ${t('chat.fileTooBig')}`}
              </span>
            </span>
            {url !== null && (
              <a href={url} download={a.name} className="shrink-0 font-medium text-primary dark:text-accent">
                {t('chat.download')}
              </a>
            )}
          </div>
        );
      })}
      {viewing !== null && isMediaUrl(viewing.url) && (
        <ImageViewer src={viewing.url} alt={attachmentAlt(viewing)} onClose={() => setViewing(null)} />
      )}
    </div>
  );
}
