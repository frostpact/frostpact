import type { PostInfo } from '../../core/gateway/types.ts';
import type { BridgeDeps } from './deps.ts';
import { archivedPosts, uniquePosts } from './forumListing.ts';
import type { ForumPostRow } from './forumPosts.ts';
import type { BridgeInbox } from './inbox.ts';
import { isForumPost } from './kinds.ts';
import type { LinkedChannels } from './linked.ts';
import type { ChannelLinks } from './links.ts';
import { forumEvent } from './live.ts';
import type { BridgeRepo } from './repo.ts';

/** A reading of the archived posts starts a minute before the last one did: the clocks of Discord and of the bot differ. */
const SINCE_MARGIN_MS = 60_000;

export type KnownPost = Pick<
  ForumPostRow,
  'threadId' | 'title' | 'pinned' | 'archived' | 'archivedAt' | 'locked' | 'tagIds'
>;

/** What a reading of a forum changes. */
export interface ForumSyncPlan {
  /** Listed by Discord, not in the portal. */
  link: PostInfo[];
  /** In the portal, with a title, a state or tags Discord says otherwise. */
  update: PostInfo[];
  /** In the portal and not listed, after a complete listing only: getPost says whether they are gone. */
  check: string[];
}

const sameTags = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',');

/** Whether Discord says of a post something else than the portal keeps. */
export function postChanged(known: KnownPost, listed: PostInfo): boolean {
  return (
    known.title !== listed.title ||
    known.pinned !== listed.pinned ||
    known.archived !== listed.archived ||
    known.locked !== listed.locked ||
    !sameTags(known.tagIds, listed.tagIds) ||
    (known.archivedAt?.getTime() ?? null) !== (listed.archivedAt?.getTime() ?? null)
  );
}

/**
 * The plan of a reading: the posts to link, to update and (after a complete listing: every archived post was read) to
 * check. A partial listing (the archived posts since the last reading) checks nothing: an old archived post is not in it.
 */
export function planForumSync(
  known: readonly KnownPost[],
  listed: readonly PostInfo[],
  complete: boolean,
): ForumSyncPlan {
  const byId = new Map(known.map((k) => [k.threadId, k]));
  const posts = uniquePosts(listed);
  const link: PostInfo[] = [];
  const update: PostInfo[] = [];
  for (const p of posts) {
    const k = byId.get(p.id);
    if (k === undefined) link.push(p);
    else if (postChanged(k, p)) update.push(p);
  }
  const seen = new Set(posts.map((p) => p.id));
  const check = complete ? known.filter((k) => !seen.has(k.threadId)).map((k) => k.threadId) : [];
  return { link, update, check };
}

export interface ForumSyncDeps {
  deps: BridgeDeps;
  repo: BridgeRepo;
  links: ChannelLinks;
  inbox: BridgeInbox;
  linked: LinkedChannels;
}

/**
 * The posts of the linked forums kept as Discord has them: the events of the threads (created, updated), and a reading
 * of every forum, complete at the start and of the recent archived posts every 10 minutes (D14).
 */
export class ForumSync {
  private readonly d: ForumSyncDeps;
  /** One reading at a time for each forum. */
  private readonly running = new Map<string, Promise<void>>();
  /** When the last reading of each forum that succeeded started. */
  private readonly lastReading = new Map<string, Date>();
  private stopping = false;

  constructor(d: ForumSyncDeps) {
    this.d = d;
  }

  /**
   * Every linked forum, one after the other: `full` reads every archived post, `recent` those archived since the last
   * reading of the forum (every one when there was none). The active posts are one request for all the forums. A forum
   * another call is reading is not read twice. Discord not answering: a warning, nothing changes, the next round tries.
   */
  async sync(mode: 'full' | 'recent'): Promise<void> {
    const forums = (await this.d.repo.allChannels()).filter((r) => r.kind === 'forum' && r.parentId === null);
    if (forums.length === 0 || this.stopping) return;
    let active: PostInfo[];
    try {
      active = await this.d.deps.gateway().listActiveThreads();
    } catch (err) {
      this.d.deps.logger.warn({ err }, 'portal forums: could not list the active posts');
      return;
    }
    for (const forum of forums) {
      if (this.stopping) return;
      await this.readOnce(
        forum.channelId,
        mode,
        active.filter((p) => p.forumId === forum.channelId),
      );
    }
  }

  private readOnce(forumId: string, mode: 'full' | 'recent', active: PostInfo[]): Promise<void> {
    const running = this.running.get(forumId);
    if (running) return running;
    const work = this.read(forumId, mode, active).finally(() => this.running.delete(forumId));
    this.running.set(forumId, work);
    return work;
  }

  private async read(forumId: string, mode: 'full' | 'recent', active: PostInfo[]): Promise<void> {
    const startedAt = this.d.deps.now();
    const last = this.lastReading.get(forumId);
    const since = mode === 'full' || last === undefined ? null : new Date(last.getTime() - SINCE_MARGIN_MS);
    let archived: PostInfo[];
    try {
      archived = await archivedPosts(this.d.deps.gateway(), forumId, since);
    } catch (err) {
      this.d.deps.logger.warn(
        { err, forumId },
        'portal forums: could not list the archived posts of a forum',
      );
      return;
    }
    const known = await this.d.repo.forumPosts.ofForum(forumId);
    const plan = planForumSync(known, [...active, ...archived], since === null);
    for (const post of plan.link) {
      if (this.stopping) return;
      await this.quietly(forumId, post.id, () => this.d.links.linkPost(forumId, post));
    }
    // A known active post the bot is not in (its join failed, or it was removed) gets no events of its messages.
    const linking = new Set(plan.link.map((p) => p.id));
    for (const post of active) {
      if (this.stopping) return;
      if (post.archived || post.joined !== false || linking.has(post.id)) continue;
      if (!known.some((k) => k.threadId === post.id)) continue;
      await this.quietly(forumId, post.id, () => this.d.deps.gateway().joinThread(post.id));
    }
    for (const post of plan.update) await this.quietly(forumId, post.id, () => this.updated(post));
    for (const id of plan.check) {
      await this.quietly(forumId, id, async () => {
        // Not listed is not gone: only Discord saying so takes a post away.
        if ((await this.d.deps.gateway().getPost(id)) === null) await this.d.links.dropDeleted(id);
      });
    }
    this.lastReading.set(forumId, startedAt);
  }

  private async quietly(forumId: string, postId: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (err) {
      this.d.deps.logger.warn({ err, forumId, postId }, 'portal forums: could not read a post again');
    }
  }

  /** A post made on Discord in a linked forum (ThreadCreate): in the portal at once, and its first message can push. */
  async created(info: PostInfo): Promise<void> {
    const forum = this.d.linked.place(info.forumId);
    if (forum?.kind !== 'forum' || forum.parentId !== null) return;
    await this.d.links.linkPost(info.forumId, info, { fresh: true });
  }

  /**
   * A post changed on Discord (ThreadUpdate, or a reading): its title, state and tags, the search text with a new title.
   * Back from archived: the bot joins it again, then the history it lacks or what it got meanwhile. A post of a linked
   * forum that is not in the portal yet (its link failed) joins it now.
   */
  async updated(info: PostInfo): Promise<void> {
    const place = this.d.linked.place(info.id);
    if (place === null) {
      const forum = this.d.linked.place(info.forumId);
      if (forum?.kind === 'forum' && forum.parentId === null) await this.d.links.linkPost(info.forumId, info);
      return;
    }
    if (!isForumPost(place)) return;
    const before = await this.d.repo.forumPosts.get(info.id);
    if (!before) return;
    await this.d.repo.forumPosts.setState(info.id, {
      title: info.title,
      pinned: info.pinned,
      archived: info.archived,
      archivedAt: info.archivedAt,
      locked: info.locked,
      tagIds: info.tagIds,
    });
    if (before.title !== info.title) await this.d.repo.forumPosts.refreshSearch(info.id);
    if (before.archived && !info.archived) await this.reopened(info.id, before.historyLoaded);
    this.d.deps.live.publish(forumEvent(place.parentId));
  }

  /** A post back from archived: joined again (a refusal is a warning), then its history or what it missed. */
  private async reopened(threadId: string, historyLoaded: boolean): Promise<void> {
    try {
      await this.d.deps.gateway().joinThread(threadId);
    } catch (err) {
      this.d.deps.logger.warn({ err, threadId }, 'portal forums: could not join a post again');
    }
    if (historyLoaded) await this.d.inbox.catchUpPlace(threadId);
    else await this.d.links.loadHistory(threadId);
  }

  /** A setting of a linked forum changed on Discord (ChannelUpdate): its page reads the forum again. */
  settingsChanged(forumId: string): void {
    this.d.deps.live.publish(forumEvent(forumId));
  }

  /** At the stop of the bot: no post is linked after the one on its way. */
  stop(): void {
    this.stopping = true;
  }

  /** Every reading on its way has ended. */
  async idle(): Promise<void> {
    await Promise.all([...this.running.values()].map((r) => r.catch(() => undefined)));
  }
}
