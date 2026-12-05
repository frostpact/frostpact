import type { PortalChannelOption } from '@api/admin';
import { Badge, Switch } from '@shared/ui';

const BADGES: Partial<Record<PortalChannelOption['kind'], string>> = {
  announcement: 'Announcements',
  forum: 'Forum',
  media: 'Media',
};

/**
 * One channel or forum of Portal channels: its name and kind, the switch, what keeps it off (#suggestions, a missing
 * permission) and, while the posts of a forum load, how far they are.
 */
export function PortalChannelItem({
  channel: c,
  busy,
  onLink,
  onUnlink,
}: {
  channel: PortalChannelOption;
  busy: boolean;
  onLink: () => void;
  onUnlink: () => void;
}) {
  const blocked = !c.linked && !c.botCanLink;
  const hint = `portal-channel-hint-${c.id}`;
  const note = c.suggestions
    ? 'Shown in the portal by Suggestions.'
    : blocked
      ? 'The bot needs Manage Webhooks in this channel.'
      : null;
  const badge = BADGES[c.kind];
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <span className="flex items-center gap-2 text-sm font-medium text-ink">
        {`#${c.name}`}
        {badge !== undefined && <Badge tone="info">{badge}</Badge>}
      </span>
      <span className="flex flex-col items-end gap-1">
        <Switch
          checked={c.linked}
          aria-label={`In the portal: #${c.name}`}
          aria-describedby={note !== null ? hint : undefined}
          label="In the portal"
          disabled={c.suggestions || blocked || busy}
          onChange={(on) => (on ? onLink() : onUnlink())}
        />
        {note !== null && (
          <span id={hint} className="text-xs text-ink-muted">
            {note}
          </span>
        )}
        {c.loading !== null && (
          <span role="status" className="text-xs text-ink-muted">
            {`Loading posts: ${c.loading.done}/${c.loading.total}`}
          </span>
        )}
      </span>
    </li>
  );
}
