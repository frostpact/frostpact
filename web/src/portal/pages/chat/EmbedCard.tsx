import { useState } from 'react';
import type { PortalAttachment, PortalEmbed, PortalNames } from '@api/portal';
import Markdown from '@portal/lib/MarkdownText';
import { embedColor, isHttpUrl, isMediaUrl } from '@portal/lib/chatView';
import { useT } from '@portal/i18n';
import ImageViewer from './ImageViewer';

/** A card of Discord (an announcement, a link preview) without buttons. */
export default function EmbedCard({
  embed,
  names,
  attachments,
}: {
  embed: PortalEmbed;
  names: PortalNames;
  /** The image of a card is one of these: it brings the size to reserve. */
  attachments: PortalAttachment[];
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const color = embedColor(embed.color);
  const image = isMediaUrl(embed.image) ? embed.image : null;
  const source = image === null ? undefined : attachments.find((a) => a.url === image);
  const size =
    source?.width != null && source.height != null ? { width: source.width, height: source.height } : null;
  // The alt text written on Discord for the attachment the card shows; without one the image stays decorative.
  const alt = source?.alt?.trim() || null;
  return (
    <div
      className="mt-1 max-w-full rounded-lg border border-line border-l-4 bg-surface-muted p-3 text-sm"
      style={color === null ? undefined : { borderLeftColor: color }}
    >
      {embed.title !== null &&
        (isHttpUrl(embed.url) ? (
          <a
            href={embed.url}
            target="_blank"
            rel="noopener noreferrer"
            className="block font-semibold text-primary underline dark:text-accent"
          >
            {embed.title}
            <span className="sr-only">{t('attribution.newTab')}</span>
          </a>
        ) : (
          <p className="font-semibold text-ink">{embed.title}</p>
        ))}
      {embed.description !== null && (
        <div className="mt-1 break-words whitespace-pre-wrap text-ink">
          <Markdown content={embed.description} names={names} />
        </div>
      )}
      {embed.fields.length > 0 && (
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2">
          {embed.fields.map((f, i) => (
            <div key={i} className={f.inline ? '' : 'col-span-2'}>
              <dt className="font-semibold text-ink">{f.name}</dt>
              <dd className="break-words whitespace-pre-wrap text-ink">
                <Markdown content={f.value} names={names} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {image !== null && (
        <button
          type="button"
          aria-label={alt === null ? t('chat.viewImage') : `${t('chat.viewImage')}: ${alt}`}
          className="mt-2 block max-w-full"
          onClick={() => setOpen(true)}
        >
          <img
            src={image}
            alt={alt ?? ''}
            loading="lazy"
            {...(size ?? {})}
            className={`h-auto max-h-60 w-auto max-w-full rounded-lg ${size === null ? 'min-h-24' : ''}`}
          />
        </button>
      )}
      {embed.footer !== null && <p className="mt-2 text-xs text-ink-muted">{embed.footer}</p>}
      {open && image !== null && (
        <ImageViewer src={image} alt={alt ?? embed.title ?? ''} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}
