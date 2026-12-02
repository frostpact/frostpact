import clsx from 'clsx';
import { MessagesSquare } from 'lucide-react';
import { EXTERNAL } from '@shared/lib/project';

const LABEL = 'Portal chat';

/** The "Portal chat" entry of the sidebar: an external link to the chat of the portal; without an address, nothing. */
export function PortalChatLink({
  url,
  collapsed,
  className,
}: {
  url: string | null;
  collapsed: boolean;
  className: string;
}) {
  if (url === null) return null;
  return (
    <a
      href={url}
      {...EXTERNAL}
      title={collapsed ? LABEL : undefined}
      aria-label={collapsed ? `${LABEL} (opens in a new tab)` : undefined}
      className={clsx(className, 'text-ink/70', collapsed ? 'justify-center w-11 mx-auto' : 'px-3')}
    >
      <MessagesSquare className="h-4 w-4 shrink-0" />
      {!collapsed && <span className="truncate">{LABEL}</span>}
      {!collapsed && <span className="sr-only"> (opens in a new tab)</span>}
    </a>
  );
}
