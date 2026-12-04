import type { PermissionView, ViewChannel } from '../../../core/gateway/types.ts';
import { isAdminLinked } from '../../bridge/kinds.ts';
import type { ChannelLinks } from '../../bridge/links.ts';
import type { BridgeRepo } from '../../bridge/repo.ts';
import type { PortalChannelGroup, PortalChannelOption, PortalChannelsList } from '../api/types.ts';

type Linkable = ViewChannel & { type: PortalChannelOption['kind'] };

const byPosition = (a: ViewChannel, b: ViewChannel) => a.position - b.position;

const linkable = (c: ViewChannel): c is Linkable =>
  c.type === 'text' || c.type === 'announcement' || c.type === 'forum' || c.type === 'media';

/**
 * The text, announcement, forum and media channels of the server by category, with whether each is linked to the
 * portal, whether the bot could link it, which forum is #suggestions and how far the posts of a forum are loaded. The
 * fields are built one by one: the row of a linked channel holds the sealed webhook token, which never leaves the server.
 */
export async function readPortalChannels(
  view: PermissionView,
  deps: { links: ChannelLinks; repo: BridgeRepo },
): Promise<PortalChannelsList> {
  const [rows, suggestions] = await Promise.all([deps.repo.allChannels(), deps.repo.suggestionsForumId()]);
  const linked = new Map(rows.filter((r) => isAdminLinked(r)).map((row) => [row.channelId, row.linkedAt]));
  // The channels of the tickets join the portal by themselves: not a choice of the Admin.
  const ticketRows = new Set(rows.filter((r) => r.kind === 'ticket').map((r) => r.channelId));
  const all = [...view.channels.values()];
  // Nor the channel of a ticket not in the portal (yet), which the channel link route refuses; one linked to the chat before that check
  // stays, so that the Admin can unlink it.
  const tickets = await deps.links.ticketChannels(
    view,
    all.filter((c) => c.type === 'text' || c.type === 'announcement').map((c) => c.id),
  );
  const hidden = (id: string) => ticketRows.has(id) || (tickets.has(id) && !linked.has(id));
  const option = (c: Linkable): PortalChannelOption => {
    const at = linked.get(c.id);
    return {
      id: c.id,
      name: c.name,
      kind: c.type,
      linked: at !== undefined,
      linkedAt: at?.toISOString() ?? null,
      botCanLink: deps.links.botCanLink(view, c),
      suggestions: c.id === suggestions,
      loading: deps.links.forumProgress(c.id),
    };
  };
  const within = (parentId: string | null): PortalChannelOption[] =>
    all
      .filter((c): c is Linkable => linkable(c) && c.parentId === parentId && !hidden(c.id))
      .sort(byPosition)
      .map(option);
  const groups: PortalChannelGroup[] = [];
  const loose = within(null);
  if (loose.length > 0) groups.push({ category: null, channels: loose });
  for (const category of all.filter((c) => c.type === 'category').sort(byPosition)) {
    const channels = within(category.id);
    if (channels.length > 0) groups.push({ category: { id: category.id, name: category.name }, channels });
  }
  return { groups };
}
