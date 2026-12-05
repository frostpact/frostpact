import { sumCounts } from './forumList.ts';
import { ApiError } from '../../../core/web/errors.ts';
import type { ChannelAbilities } from '../../../core/discordPermissions.ts';
import type { PermissionView } from '../../../core/gateway/types.ts';
import type { Viewer } from '../../bridge/access.ts';
import { INLINE_TYPES, MAX_PROXY_BYTES } from '../../bridge/media.ts';
import type { BridgeMessageRow, PortalChannelRow, UnreadCount } from '../../bridge/repo.ts';
import type { BridgeServices } from '../../bridge/services.ts';
import type {
  PortalAuthor,
  PortalChannel,
  PortalMessage,
  PortalMessagePage,
  PortalNames,
} from '../api/types.ts';
import { announcementsOf } from '../read/events.ts';
import { activeTimeout } from '../silence.ts';
import { portalStrings } from '../strings.ts';
import type { ChatNames } from './names.ts';

const EXCERPT = 80;

const cut = (text: string, max: number) => {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
};

export function toPortalMessage(
  row: BridgeMessageRow,
  author: PortalAuthor,
  reply: { row: BridgeMessageRow; author: PortalAuthor } | null,
  eventOccurrenceId: number | null = null,
): PortalMessage {
  const media = (attachmentId: string) => `/media/a/${row.id}/${attachmentId}`;
  return {
    id: String(row.id),
    channelId: row.channelId,
    author,
    content: row.content,
    replyTo: reply
      ? { id: String(reply.row.id), author: reply.author.name, excerpt: cut(reply.row.content, EXCERPT) }
      : null,
    embeds: row.embeds.map((e) => ({
      title: e.title,
      description: e.description,
      url: e.url,
      color: e.color,
      fields: e.fields,
      footer: e.footer,
      image: e.imageAttachment === null ? null : media(e.imageAttachment),
    })),
    attachments: row.attachments.map((a) => ({
      id: a.id,
      name: a.name,
      size: a.size,
      image: INLINE_TYPES.has(a.contentType ?? ''),
      width: a.width,
      height: a.height,
      url: a.size > MAX_PROXY_BYTES ? null : media(a.id),
      // A row saved before the field has no `description` (undefined at run time, whatever the type says).
      alt: (a.description as string | null | undefined)?.trim() || null,
    })),
    reactions: row.reactions.map((r) => ({
      emoji: {
        id: r.emoji.id,
        name: r.emoji.name,
        url: r.emoji.id === null ? null : `/media/e/${r.emoji.id}`,
      },
      count: r.count,
    })),
    mentioned: row.mentionedIdentityIds,
    viaPortal: row.viaPortal,
    forwarded: row.forwarded,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    editedAt: row.editedAt?.toISOString() ?? null,
    eventOccurrenceId: eventOccurrenceId === null ? null : String(eventOccurrenceId),
  };
}

export interface ReaderDeps {
  bridge: BridgeServices;
  names: ChatNames;
  now: () => Date;
}

/** What a person reads of the chat: the channels they see, their unread counts and the messages. */
export class ChatReader {
  private readonly deps: ReaderDeps;

  constructor(deps: ReaderDeps) {
    this.deps = deps;
  }

  /** A place as the portal shows it: a timeout of Discord takes the writing away. */
  private toChannel(
    p: { link: PortalChannelRow; can: ChannelAbilities },
    name: string,
    category: PortalChannel['category'],
    count: UnreadCount | undefined,
    muted: boolean,
    timedOut: boolean,
    forumType: PortalChannel['forumType'],
  ): PortalChannel {
    return {
      id: p.link.channelId,
      name,
      category,
      kind: p.link.kind,
      forumType,
      can: timedOut
        ? { ...p.can, write: false, attach: false, mentionEveryone: false, manageMessages: false }
        : p.can,
      unread: count?.unread ?? 0,
      mentions: count?.mentions ?? 0,
      muted,
      lastMessageId: count?.lastId == null ? null : String(count.lastId),
    };
  }

  /**
   * The channels and forums the person sees, in the order of Discord; a forum counts the messages of its posts (a muted post is left out of the sums of its forum). A
   * timeout of Discord takes the writing away.
   */
  async channels(viewer: Viewer): Promise<PortalChannel[]> {
    const { repo, access, linked } = this.deps.bridge;
    const visible = await access.visible(viewer);
    const postsOf = new Map(
      visible
        .filter((v) => v.link.kind === 'forum')
        .map((v) => [v.link.channelId, linked.threadsOf(v.link.channelId)]),
    );
    const ids = [
      ...visible.filter((v) => v.link.kind !== 'forum').map((v) => v.link.channelId),
      ...[...postsOf.values()].flat(),
    ];
    const [counts, muted] = await Promise.all([
      repo.unread(viewer.identityId, ids),
      repo.muted(viewer.identityId),
    ]);
    const timedOut = activeTimeout(viewer, this.deps.now()) !== null;
    return visible.map((v) => {
      const posts = postsOf.get(v.link.channelId);
      return this.toChannel(
        v,
        v.channel.name,
        v.category ? { id: v.category.id, name: v.category.name } : null,
        posts === undefined
          ? counts.get(v.link.channelId)
          : sumCounts(posts.filter((id) => !muted.has(id)).map((id) => counts.get(id))),
        muted.has(v.link.channelId),
        timedOut,
        v.link.kind !== 'forum' ? null : v.channel.type === 'media' ? 'media' : 'forum',
      );
    });
  }

  /**
   * One place for the page of a ticket or of a suggestion: null when the person does not see it. `view`: the
   * view of the server the caller already read, for the name.
   */
  async place(viewer: Viewer, channelId: string, view?: PermissionView): Promise<PortalChannel | null> {
    const { repo, access, deps } = this.deps.bridge;
    const place = await access.inChannel(viewer, channelId);
    if (!place) return null;
    const [counts, muted, names] = await Promise.all([
      repo.unread(viewer.identityId, [channelId]),
      repo.muted(viewer.identityId),
      view ?? deps.gateway().permissionView(),
    ]);
    const timedOut = activeTimeout(viewer, this.deps.now()) !== null;
    // A thread is not in the view: the page names it (the title of the suggestion).
    const name = names.channels.get(channelId)?.name ?? '';
    return this.toChannel(place, name, null, counts.get(channelId), muted.has(channelId), timedOut, null);
  }

  /** The channels that are not muted and have unread messages. */
  async unreadTotal(viewer: Viewer): Promise<number> {
    return (await this.channels(viewer)).filter((c) => !c.muted && c.unread > 0).length;
  }

  async page(
    viewer: Viewer,
    channelId: string,
    before: number | null,
    limit: number,
  ): Promise<PortalMessagePage> {
    const { repo, access } = this.deps.bridge;
    if (!(await access.inChannel(viewer, channelId))) {
      throw new ApiError(403, 'forbidden', portalStrings.forbidden);
    }
    const { rows, hasMore } = await repo.page(channelId, { before, limit, viewer: viewer.identityId });
    return { ...(await this.render(rows, viewer)), hasMore };
  }

  /**
   * The rows as the portal shows them, with the rows they answer and the names of the mentions, read once. `null`
   * for a viewer: the names of every channel, for a stream that filters them per session afterwards.
   */
  async render(
    rows: readonly BridgeMessageRow[],
    viewer: Viewer | null,
  ): Promise<{ messages: PortalMessage[]; names: PortalNames; view: PermissionView }> {
    const { repo, deps, access } = this.deps.bridge;
    const replyIds = [...new Set(rows.flatMap((r) => (r.replyToId === null ? [] : [r.replyToId])))];
    const replies = new Map((await repo.messages(replyIds)).map((r) => [r.id, r]));
    const view = await deps.gateway().permissionView();
    const { authors, names } = await this.deps.names.of(
      [...rows, ...replies.values()],
      view,
      (id) => viewer === null || access.canView(view, viewer, id),
    );
    const author = (row: BridgeMessageRow): PortalAuthor =>
      authors.get(row.id) ?? { id: null, name: null, kind: 'discord', discord: false };
    // The announcements of the events among these rows: the portal shows their answers under the card.
    const announced = await announcementsOf(
      deps.db,
      rows.flatMap((r) => (r.discordMessageId === null ? [] : [r.discordMessageId])),
    );
    return {
      messages: rows.map((row) => {
        const target = row.replyToId === null ? undefined : replies.get(row.replyToId);
        return toPortalMessage(
          row,
          author(row),
          target ? { row: target, author: author(target) } : null,
          announced.get(row.discordMessageId ?? '') ?? null,
        );
      }),
      names,
      view,
    };
  }
}
