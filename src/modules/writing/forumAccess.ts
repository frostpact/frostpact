import type { WritingTag } from '../../adapters/writing.ts';
import { forumAbilities } from '../../core/discordPermissions.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import { permissionsOf } from '../bridge/access.ts';
import type { BridgeRepo } from '../bridge/repo.ts';

/** What a member of the server may do in a forum, for /draft: the same rules as the portal, read from Discord. */
export interface MemberForum {
  /** View Channel, Read Message History and Send Messages in the forum, and not timed out. */
  createPost: boolean;
  /** The tags of the forum the person may choose: the moderated ones only with Manage Threads. */
  tags: WritingTag[];
  requireTag: boolean;
  /** An Admin linked the forum to the portal: the draft opens there too. */
  linked: boolean;
}

/** Null when the forum or the member is not known to the bot. Works without the bridge and the portal. */
export async function forumForMember(
  deps: { gateway: () => GuildGateway; repo: Pick<BridgeRepo, 'channel'> },
  userId: string,
  forumId: string,
  now: Date,
): Promise<MemberForum | null> {
  const gw = deps.gateway();
  const info = gw.forumInfo(forumId);
  const member = info ? await gw.getMember(userId) : null;
  if (!info || !member) return null;
  const view = await gw.permissionView();
  const channel = view.channels.get(forumId);
  if (!channel) return null;
  const bits = permissionsOf(
    view,
    { discordUserId: member.id, roleIds: member.roleIds, administrator: member.administrator },
    channel,
  );
  const can = forumAbilities(bits);
  const timedOut = !member.administrator && member.timeoutUntil !== null && member.timeoutUntil > now;
  const link = await deps.repo.channel(forumId);
  return {
    createPost: can.createPost && !timedOut,
    tags: info.tags.filter((t) => !t.moderated || can.moderate).map(({ id, name }) => ({ id, name })),
    requireTag: info.requireTag,
    linked: link?.kind === 'forum' && link.parentId === null,
  };
}
