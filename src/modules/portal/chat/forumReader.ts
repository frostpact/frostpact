import { fold } from '../../../core/fold.ts';
import type { ForumInfo } from '../../../core/gateway/types.ts';
import { ApiError, webStrings } from '../../../core/web/errors.ts';
import { readPeople } from '../../admin/read/people.ts';
import type { Viewer } from '../../bridge/access.ts';
import type { ListedPost } from '../../bridge/forumPosts.ts';
import type { BridgeServices } from '../../bridge/services.ts';
import type {
  PortalForum,
  PortalForumPost,
  PortalForumPostDetail,
  PortalForumPostPage,
  PortalForumSort,
} from '../api/types.ts';
import { activeTimeout } from '../silence.ts';
import {
  decodeCursor,
  defaultSort,
  defaultView,
  encodeCursor,
  postAbilities,
  postExcerpt,
  postImage,
} from './forumList.ts';
import type { ChatNames } from './names.ts';
import type { ChatReader } from './reader.ts';

/** The same answer for a forum or a post that is not there and one the person does not see. */
const notFound = () => new ApiError(404, 'not_found', webStrings.notFound);

export interface ForumReaderDeps {
  bridge: BridgeServices;
  names: ChatNames;
  reader: ChatReader;
  now: () => Date;
}

/** The query of the posts route, as the route validated it. */
export interface ForumPostsQuery {
  sort?: PortalForumSort;
  tags: string[];
  q: string;
  cursor?: string;
  limit: number;
}

/** What a person reads of the forums an Admin linked: a forum, the page of its posts, a post. */
export class ForumReader {
  private readonly d: ForumReaderDeps;

  constructor(d: ForumReaderDeps) {
    this.d = d;
  }

  async forum(viewer: Viewer, forumId: string): Promise<PortalForum> {
    const { access, repo, deps } = this.d.bridge;
    const found = await access.inForum(viewer, forumId);
    if (!found) throw notFound();
    const info = deps.gateway().forumInfo(forumId);
    const type = found.channel.type === 'media' ? 'media' : 'forum';
    const [muted, followed] = await Promise.all([
      repo.muted(viewer.identityId),
      repo.follows.followed(viewer.identityId),
    ]);
    const timedOut = activeTimeout(viewer, this.d.now()) !== null;
    const allowed = (ability: boolean) => ability && !timedOut;
    return {
      id: forumId,
      name: found.channel.name,
      type,
      guidelines: info?.guidelines ?? null,
      tags: (info?.tags ?? []).map((t) => ({
        id: t.id,
        name: t.name,
        emoji: t.emoji,
        moderated: t.moderated,
      })),
      requireTag: info?.requireTag ?? false,
      slowmode: { post: info?.postSlowmode ?? 0, reply: info?.replySlowmode ?? 0 },
      defaultSort: defaultSort(info),
      defaultView: defaultView(type, info),
      muted: muted.has(forumId),
      followed: followed.has(forumId),
      can: {
        read: true,
        write: allowed(found.can.write),
        createPost: allowed(found.forum.createPost),
        attach: allowed(found.forum.attach),
        moderate: allowed(found.forum.moderate),
      },
    };
  }

  /** A page of the posts: the pinned one on the first page only (when it passes the filters), then the others. */
  async posts(viewer: Viewer, forumId: string, q: ForumPostsQuery): Promise<PortalForumPostPage> {
    const { access, repo, deps } = this.d.bridge;
    if (!(await access.inForum(viewer, forumId))) throw notFound();
    const cursor = q.cursor === undefined ? null : decodeCursor(q.cursor);
    if (q.cursor !== undefined && cursor === null) throw new ApiError(400, 'invalid', webStrings.invalid);
    const info = deps.gateway().forumInfo(forumId);
    const sort = q.sort ?? defaultSort(info);
    const filter = { sort, tagIds: q.tags, search: fold(q.q.trim()) };
    const [page, pinned] = await Promise.all([
      repo.forumPosts.list(forumId, { ...filter, pinned: false, cursor, limit: q.limit }),
      cursor === null
        ? repo.forumPosts.list(forumId, { ...filter, pinned: true, cursor: null, limit: 1 })
        : Promise.resolve({ rows: [], more: false }),
    ]);
    const shown = await this.render(viewer, [...pinned.rows, ...page.rows], info);
    const last = page.rows.at(-1);
    return {
      pinned: pinned.rows.length > 0 ? (shown[0] ?? null) : null,
      posts: shown.slice(pinned.rows.length),
      nextCursor:
        page.more && last !== undefined
          ? encodeCursor(sort === 'activity' ? last.lastActivityAt : last.createdAt, last.threadId)
          : null,
    };
  }

  /**
   * A post and its conversation. A post with its first message only (archived when its forum was linked) loads its
   * history first; when Discord does not give it, the answer comes anyway with `historyFailed`.
   */
  async post(viewer: Viewer, forumId: string, postId: string): Promise<PortalForumPostDetail> {
    const { access, linked, links, repo, deps } = this.d.bridge;
    const place = linked.place(postId);
    if (place?.kind !== 'forum' || place.parentId !== forumId) throw notFound();
    const found = await access.inForum(viewer, forumId);
    if (!found) throw notFound();
    const row = await repo.forumPosts.get(postId);
    if (!row) throw notFound();
    const historyFailed = row.historyLoaded ? false : !(await links.loadHistory(postId));
    const [listed, channel] = await Promise.all([
      repo.forumPosts.listed(postId),
      this.d.reader.place(viewer, postId),
    ]);
    if (!listed || !channel) throw notFound();
    const [post] = await this.render(viewer, [listed], deps.gateway().forumInfo(forumId));
    if (!post) throw notFound();
    const { edit, moderate } = postAbilities(
      row,
      viewer,
      found.forum,
      activeTimeout(viewer, this.d.now()) !== null,
    );
    return { post, place: { ...channel, name: row.title }, historyFailed, can: { edit, moderate } };
  }

  /** The rows as the list shows them: one read of the counts, the first messages, the view and the people for all. */
  private async render(
    viewer: Viewer,
    rows: readonly ListedPost[],
    info: ForumInfo | null,
  ): Promise<PortalForumPost[]> {
    if (rows.length === 0) return [];
    const { access, repo, deps } = this.d.bridge;
    const ids = rows.map((r) => r.threadId);
    const [counts, firsts, view, people, muted, followed] = await Promise.all([
      repo.unread(viewer.identityId, ids),
      repo.forumPosts.firstMessages(ids),
      deps.gateway().permissionView(),
      // A post of the portal has no Discord author: its person is named by the nickname of the main account.
      readPeople(
        deps,
        rows.filter((r) => r.ownerDiscordId === null).map((r) => r.ownerIdentityId),
      ),
      repo.muted(viewer.identityId),
      repo.follows.followed(viewer.identityId),
    ]);
    const { names } = await this.d.names.of([...firsts.values()], view, (id) =>
      access.canView(view, viewer, id),
    );
    const tags = info?.tags ?? [];
    return rows.map((r) => {
      const first = firsts.get(r.threadId);
      const count = counts.get(r.threadId);
      const name =
        r.ownerDiscordId !== null
          ? (this.d.names.member(r.ownerDiscordId)?.displayName ?? null)
          : r.ownerIdentityId !== null
            ? (people.get(r.ownerIdentityId)?.nickname ?? null)
            : null;
      return {
        id: r.threadId,
        title: r.title,
        author: { id: r.ownerIdentityId, name },
        createdAt: r.createdAt.toISOString(),
        lastActivityAt: r.lastActivityAt.toISOString(),
        pinned: r.pinned,
        archived: r.archived,
        locked: r.locked,
        tags: tags.filter((t) => r.tagIds.includes(t.id)).map((t) => t.name),
        unread: count?.unread ?? 0,
        mentions: count?.mentions ?? 0,
        followed: followed.has(r.threadId),
        muted: muted.has(r.threadId),
        excerpt: postExcerpt(first, names),
        image: postImage(first),
      };
    });
  }
}
