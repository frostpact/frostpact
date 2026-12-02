import { EXTERNAL } from '@shared/lib/project';

/** The line on top of Portal channels: these channels are read and written in the portal chat; without an address, nothing. */
export function PortalChatNote({ url }: { url: string | null }) {
  if (url === null) return null;
  return (
    <p className="mb-4 text-sm text-ink/70">
      These are the Discord channels shown in the portal. To read and write in them, open the{' '}
      <a href={url} {...EXTERNAL} className="font-medium text-primary underline underline-offset-2">
        portal chat
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
      .
    </p>
  );
}
