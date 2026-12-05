import {
  computePermissions,
  forumAbilities,
  portalAbilities,
  ALL_PERMISSIONS,
  type ChannelAbilities,
  type ForumAbilities,
  type PermissionGuild,
} from '../../core/discordPermissions.ts';
import type {
  GuildGateway,
  MemberInfo,
  PermissionView,
  ResolvedOverwrite,
  ViewChannel,
} from '../../core/gateway/types.ts';
import type { IdentityId, Person } from '../../core/identity/types.ts';
import { AUTHOR_ALLOW } from '../tickets/access.ts';
import { isForumRow, isThread } from './kinds.ts';
import type { LinkedChannels } from './linked.ts';
import type { BridgeRepo, PortalChannelRow } from './repo.ts';

/** What the algorithm needs of a person. */
export interface Viewer {
  identityId: IdentityId;
  /** The member overwrite and the snowflake of a person with Discord. */
  discordUserId: string | null;
  /** The real roles on Discord, or the roles the sync would give; @everyone is added by the algorithm. */
  roleIds: readonly string[];
  /** Server owner or Administrator: every permission. Never for a person without Discord. */
  administrator: boolean;
  /** A timeout on Discord: no writing until then. */
  timeoutUntil: Date | null;
}

export interface ViewerSource {
  person: Person;
  info: MemberInfo | null;
  roleIds: readonly string[];
}

export function viewerOf(src: ViewerSource): Viewer {
  return {
    identityId: src.person.id,
    discordUserId: src.info?.id ?? null,
    roleIds: src.roleIds,
    administrator: src.info?.administrator ?? false,
    timeoutUntil: src.info?.timeoutUntil ?? null,
  };
}

/** Who a permission check is about: the roles, the snowflake, Administrator, and the person. */
export type AccessHolder = Pick<Viewer, 'roleIds' | 'discordUserId' | 'administrator'> & {
  /** The person, for the tickets reached through ticket_participants (no Discord); left out, none counts. */
  identityId?: IdentityId;
};

/** A place of the portal the person sees, with what they may do there (the chat routes on any kind). */
export interface PortalPlace {
  link: PortalChannelRow;
  can: ChannelAbilities;
}

export interface VisibleChannel extends PortalPlace {
  channel: ViewChannel;
  category: ViewChannel | null;
}

/** A forum an Admin linked that the person sees, with what they may do in it as a whole. */
export interface VisibleForum extends VisibleChannel {
  forum: ForumAbilities;
}

/** A person added to a ticket without Discord has, in its channel, what its author has. */
export function participantOverwrite(identityId: IdentityId): ResolvedOverwrite {
  return { id: identityId, type: 'member', allow: AUTHOR_ALLOW, deny: 0n };
}

/** The permissions of a person in a channel: Administrator (and the owner) has them all. */
export function permissionsOf(
  view: PermissionGuild,
  holder: AccessHolder,
  channel: Pick<ViewChannel, 'overwrites'>,
  memberId: string | undefined = holder.discordUserId ?? undefined,
): bigint {
  if (holder.administrator) return ALL_PERMISSIONS;
  return computePermissions(view, { overwrites: channel.overwrites }, holder.roleIds, memberId);
}

export interface ChannelAccessDeps {
  gateway: () => GuildGateway;
  repo: BridgeRepo;
  linked: LinkedChannels;
}

export class ChannelAccess {
  private readonly deps: ChannelAccessDeps;

  constructor(deps: ChannelAccessDeps) {
    this.deps = deps;
  }

  permissions(
    view: PermissionView,
    viewer: AccessHolder,
    channel: Pick<ViewChannel, 'overwrites'>,
    memberId: string | undefined = viewer.discordUserId ?? undefined,
  ): bigint {
    return permissionsOf(view, viewer, channel, memberId);
  }

  /**
   * The bits of a person in a place, and whether it is a thread: a thread of #suggestions has the permissions of its forum,
   * a person added to a ticket without Discord has an author's there. Null: not in the view
   * (deleted, or a thread whose forum is gone), or a thread whose parent is not a forum. No request to Discord: the view
   * and the memory only.
   */
  private bitsIn(
    view: PermissionView,
    holder: AccessHolder,
    channelId: string,
  ): { bits: bigint; thread: boolean } | null {
    const place = this.deps.linked.place(channelId);
    if (place !== null && isThread(place)) {
      const forum = view.channels.get(place.parentId);
      // Only the permissions of a forum or a media channel: a parent that is a channel of the chat or a ticket would
      // lend its own.
      if (forum?.type !== 'forum' && forum?.type !== 'media') return null;
      return { bits: this.permissions(view, holder, forum), thread: true };
    }
    const channel = view.channels.get(channelId);
    if (!channel) return null;
    const { identityId } = holder;
    if (
      place?.kind === 'ticket' &&
      holder.discordUserId === null &&
      identityId !== undefined &&
      this.deps.linked.isParticipant(channelId, identityId)
    ) {
      const overwrites = [...channel.overwrites, participantOverwrite(identityId)];
      return { bits: this.permissions(view, holder, { overwrites }, identityId), thread: false };
    }
    return { bits: this.permissions(view, holder, channel), thread: false };
  }

  canView(view: PermissionView, viewer: AccessHolder, channelId: string): boolean {
    const got = this.bitsIn(view, viewer, channelId);
    return got !== null && portalAbilities(got.bits, got.thread).view;
  }

  /**
   * The places an Admin linked that the person sees, in the order of Discord: the channels of the chat and the forums. A
   * forum is read as its posts (Send Messages in Threads is its writing). The tickets and the threads are not listed.
   */
  async visible(viewer: Viewer): Promise<VisibleChannel[]> {
    const [view, links] = await Promise.all([
      this.deps.gateway().permissionView(),
      this.deps.repo.channels(),
    ]);
    const out: VisibleChannel[] = [];
    for (const link of links) {
      const channel = view.channels.get(link.channelId);
      // Deleted on Discord: the bridge unlinks it (channelDelete).
      if (!channel) continue;
      const can = portalAbilities(this.permissions(view, viewer, channel), link.kind === 'forum');
      if (!can.view) continue;
      const category = channel.parentId === null ? null : (view.channels.get(channel.parentId) ?? null);
      out.push({ link, channel, category, can });
    }
    return out.sort(
      (a, b) =>
        (a.category?.position ?? -1) - (b.category?.position ?? -1) ||
        a.channel.position - b.channel.position,
    );
  }

  /** Every place of the portal the person sees now: the stream and the emoji proxy read from it. */
  async visibleIds(viewer: Viewer): Promise<Set<string>> {
    const view = await this.deps.gateway().permissionView();
    const ids = new Set<string>();
    for (const id of this.deps.linked.ids()) {
      const place = this.deps.linked.place(id);
      // The row of the forum holds the webhook of its threads: it is not a place to read.
      if (place !== null && isForumRow(place)) continue;
      if (this.canView(view, viewer, id)) ids.add(id);
    }
    return ids;
  }

  /** A forum an Admin linked that the person sees, read as its posts; null otherwise (#suggestions too). */
  async inForum(viewer: Viewer, forumId: string): Promise<VisibleForum | null> {
    const link = await this.deps.repo.channel(forumId);
    if (link?.kind !== 'forum' || link.parentId !== null) return null;
    const view = await this.deps.gateway().permissionView();
    const channel = view.channels.get(forumId);
    if (channel?.type !== 'forum' && channel?.type !== 'media') return null;
    const bits = this.permissions(view, viewer, channel);
    const can = portalAbilities(bits, true);
    if (!can.view) return null;
    const category = channel.parentId === null ? null : (view.channels.get(channel.parentId) ?? null);
    return { link, channel, category, can, forum: forumAbilities(bits) };
  }

  /** One place of any kind the person sees, or null (not in the portal, gone, hidden, or the row of a forum). */
  async inChannel(viewer: Viewer, channelId: string): Promise<PortalPlace | null> {
    const link = await this.deps.repo.channel(channelId);
    if (!link || isForumRow(link)) return null;
    const view = await this.deps.gateway().permissionView();
    const got = this.bitsIn(view, viewer, channelId);
    if (got === null) return null;
    const can = portalAbilities(got.bits, got.thread);
    if (!can.view) return null;
    // A closed suggestion, or a post of a forum locked on Discord: reading yes, writing no.
    if (got.thread) {
      const closed =
        link.kind === 'suggestion'
          ? await this.deps.repo.threadClosed(channelId)
          : await this.deps.repo.forumPosts.locked(channelId);
      if (closed) return { link, can: { ...can, write: false, attach: false, mentionEveryone: false } };
    }
    return { link, can };
  }
}
