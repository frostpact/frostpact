import { PermissionFlagsBits, SnowflakeUtil } from 'discord.js';
import { ALL_PERMISSIONS, computePermissions } from '../../core/discordPermissions.ts';
import { UserFacingError } from '../../core/errors.ts';
import {
  ChannelGoneError,
  MissingPermissionsError,
  TooManyWebhooksError,
} from '../../core/gateway/errors.ts';
import type {
  PermissionView,
  PostInfo,
  ViewChannel,
  ViewChannelType,
  WebhookRef,
} from '../../core/gateway/types.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { Actor } from '../../core/permissions.ts';
import { SecretBoxError } from '../../core/secretBox.ts';
import { coreStrings } from '../../core/strings.ts';
import type { BridgeDeps } from './deps.ts';
import type { BridgeInbox } from './inbox.ts';
import { listForumPosts } from './forumListing.ts';
import { searchTextOf, type NewForumPost } from './forumPosts.ts';
import { isAdminLinked, isForumPost, isForumRow, isThread } from './kinds.ts';
import type { LinkedChannels } from './linked.ts';
import { forumEvent } from './live.ts';
import type { BridgeRepo, PortalChannelRow } from './repo.ts';
import { bridgeStrings, webhookName } from './strings.ts';
import type { WebhookVault } from './vault.ts';

/** How far before the link the recovery of an empty channel starts: a clock a little ahead must not skip messages. */
const CLOCK_MARGIN_MS = 10_000;
const LINKABLE: ReadonlySet<ViewChannelType> = new Set(['text', 'announcement', 'forum', 'media']);
/** A forum or a media channel: linked with its posts. */
const FORUMS: ReadonlySet<ViewChannelType> = new Set(['forum', 'media']);

export type LinkResult =
  | { kind: 'linked'; loaded: number; notes: string[] }
  | { kind: 'forum'; posts: number }
  | { kind: 'already' };
export type PlaceLink = 'linked' | 'already' | 'failed';
/** After a link that failed, the next try waits this long. */
export const LINK_RETRY_MS = 5 * 60_000;
/** A post whose history Discord did not give is not asked again for this long (its page opens again and again). */
export const HISTORY_RETRY_MS = 60_000;

/** The posts of a forum loading in the background after its link. */
interface ForumLoad {
  done: number;
  total: number;
  failed: number;
  /** Set by an unlink: the load ends after the post on its way. */
  cancelled: boolean;
  finished: Promise<void>;
}

export interface LinksDeps {
  deps: BridgeDeps;
  repo: BridgeRepo;
  vault: WebhookVault;
  inbox: BridgeInbox;
  linked: LinkedChannels;
}

/**
 * The places of the portal: the channels of the chat, linked and unlinked by an Admin, and the
 * channels of the tickets, linked by themselves.
 */
export class ChannelLinks {
  private readonly deps: BridgeDeps;
  private readonly repo: BridgeRepo;
  private readonly vault: WebhookVault;
  private readonly inbox: BridgeInbox;
  private readonly linked: LinkedChannels;
  /** One recreation at a time for each owner of a webhook: a channel, or the forum of a thread. */
  private readonly recreating = new Map<string, Promise<WebhookRef>>();
  /** One webhook at a time for each forum. */
  private readonly forumHooks = new Map<string, Promise<WebhookRef | null>>();
  /** One link at a time for each place: the request of the portal and the notice of the opening ask together. */
  private readonly linking = new Map<string, Promise<PlaceLink>>();
  /** When the link of a ticket, or the webhook of a forum, last failed (by channel id). */
  private readonly failedAt = new Map<string, number>();
  /** When the history of a post last failed to load, by thread (in memory, like failedAt). */
  private readonly historyFailedAt = new Map<string, number>();
  /** Set by stop(): the link of the open tickets ends after the one on its way. */
  private stopping = false;
  /** The link of the open tickets on its way, for stop() to wait. */
  private openTickets: Promise<number> | null = null;
  /** One load of the history at a time for each post. */
  private readonly histories = new Map<string, Promise<boolean>>();
  /** The posts of a forum loading in the background, by forum. */
  private readonly forumLoads = new Map<string, ForumLoad>();

  constructor(d: LinksDeps) {
    this.deps = d.deps;
    this.repo = d.repo;
    this.vault = d.vault;
    this.inbox = d.inbox;
    this.linked = d.linked;
  }

  /** The bot can make and use a webhook here: View Channel, Manage Webhooks, Read Message History. */
  botCanLink(view: PermissionView, channel: ViewChannel): boolean {
    const bits = view.bot.administrator
      ? ALL_PERMISSIONS
      : computePermissions(view, { overwrites: channel.overwrites }, view.bot.roleIds, view.bot.id);
    const needed =
      PermissionFlagsBits.ViewChannel |
      PermissionFlagsBits.ManageWebhooks |
      PermissionFlagsBits.ReadMessageHistory;
    return (bits & needed) === needed;
  }

  /**
   * The channels of the tickets among these: one a ticket has or had, whatever its status, or one in
   * 🎫 TICKETS, where the bot makes the channel of a ticket before its row is written. They join the portal only as
   * tickets: as channels of the chat they would be in the list of the Chat, their text in the pushes, and
   * their people without Discord out.
   */
  async ticketChannels(view: PermissionView, channelIds: readonly string[]): Promise<Set<string>> {
    const [category, owned] = await Promise.all([
      this.repo.ticketsCategoryId(),
      this.repo.ticketChannelIds(channelIds),
    ]);
    return new Set(
      channelIds.filter(
        (id) => owned.has(id) || (category !== null && view.channels.get(id)?.parentId === category),
      ),
    );
  }

  /** A webhook, its token sealed, the last 100 messages, the audit. Admins only. */
  async link(actor: Actor, channelId: string): Promise<LinkResult> {
    if (!actor.isAdmin) throw new UserFacingError(coreStrings.noPermission);
    const gateway = this.deps.gateway();
    const view = await gateway.permissionView();
    const channel = view.channels.get(channelId);
    if (!channel) throw new UserFacingError(bridgeStrings.channelNotFound);
    if (!LINKABLE.has(channel.type)) throw new UserFacingError(bridgeStrings.notTextChannel);
    // #suggestions is in the portal through its own page (votes, statuses), never as a forum of the Chat.
    if (FORUMS.has(channel.type) && channelId === (await this.repo.suggestionsForumId()))
      throw new UserFacingError(bridgeStrings.suggestionsForum);
    if ((await this.ticketChannels(view, [channelId])).size > 0)
      throw new UserFacingError(bridgeStrings.ticketChannel);
    if (await this.repo.channel(channelId)) return { kind: 'already' };
    if (!this.botCanLink(view, channel)) throw new UserFacingError(bridgeStrings.needsManageWebhooks);
    let hook: WebhookRef;
    try {
      hook = await gateway.createWebhook(channelId, webhookName(this.deps.brand), await this.deps.avatar());
    } catch (err) {
      if (err instanceof TooManyWebhooksError) throw new UserFacingError(bridgeStrings.tooManyWebhooks);
      if (err instanceof ChannelGoneError) throw new UserFacingError(bridgeStrings.channelNotFound);
      if (err instanceof MissingPermissionsError)
        throw new UserFacingError(bridgeStrings.needsManageWebhooks);
      throw err;
    }
    if (FORUMS.has(channel.type)) return this.linkForum(actor, channelId, hook);
    const { inserted, loaded, loadFailed } = await this.attach({
      channelId,
      kind: 'linked',
      parentId: null,
      hook,
      ownsHook: true,
      linkedBy: actor.identityId,
    });
    // Two Admins at once: the second webhook went away.
    if (!inserted) return { kind: 'already' };
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'portal.channel.link',
      target: `<#${channelId}>`,
      details: { loaded },
      allianceId: null,
    });
    return { kind: 'linked', loaded, notes: loadFailed ? [bridgeStrings.loadFailed] : [] };
  }

  private once<T>(map: Map<string, Promise<T>>, key: string, work: () => Promise<T>): Promise<T> {
    const running = map.get(key);
    if (running) return running;
    const promise = work().finally(() => map.delete(key));
    map.set(key, promise);
    return promise;
  }

  /**
   * The row of a place with its webhook (sealed for the row), the recent messages in the queue of the place before it
   * counts as linked, and the start of the recovery. `inserted: false`: the place was linked
   * meanwhile (a webhook this call owns is deleted).
   */
  private async attach(input: {
    channelId: string;
    kind: PortalChannelRow['kind'];
    parentId: string | null;
    hook: WebhookRef;
    /** False for the webhook of a forum, which its threads share. */
    ownsHook: boolean;
    linkedBy: IdentityId | null;
    /** When the place counts as linked; left out, now (never before the webhook was made). */
    linkedAt?: Date;
    /** What is saved now: the newest 100 messages (default), or the first one only (an archived post). */
    history?: 'latest' | 'first';
    /** The row of forum_posts of a post, written in one transaction with its place. */
    post?: NewForumPost;
  }): Promise<{ inserted: boolean; loaded: number; loadFailed: boolean }> {
    const { channelId, hook } = input;
    const drop = async () => {
      if (input.ownsHook) await this.deleteOrReport(channelId, hook.id);
    };
    const place = {
      channelId,
      kind: input.kind,
      parentId: input.parentId,
      webhookId: hook.id,
      webhookTokenEnc: this.vault.seal(channelId, hook.token),
      linkedBy: input.linkedBy,
      // What the place had before its link counts as older than the link (the card of a ticket and the
      // history push nothing), also with the clock of the VPS behind Discord's: never before the webhook was made,
      // on the clock of Discord (its id is a snowflake). For a webhook made before (a forum) the clock of the bot wins.
      linkedAt:
        input.linkedAt ?? new Date(Math.max(this.deps.now().getTime(), SnowflakeUtil.timestampFrom(hook.id))),
    };
    let inserted: boolean;
    try {
      inserted =
        input.post === undefined
          ? await this.repo.insertChannel(place)
          : await this.repo.forumPosts.insert(place, input.post);
    } catch (err) {
      await drop();
      throw err;
    }
    if (!inserted) {
      await drop();
      return { inserted: false, loaded: 0, loadFailed: false };
    }
    // The history goes into the queue of the place before the place counts as linked: the live events that follow
    // wait behind it and take higher ids than the history.
    const gateway = this.deps.gateway();
    const read =
      input.history === 'first'
        ? async () => {
            // The first message of a post has the id of the post.
            const first = await gateway.chatMessage(channelId, channelId);
            return first === null ? [] : [first];
          }
        : () => gateway.latestMessages(channelId, 100);
    const loading = this.inbox.load(channelId, read, { history: input.post !== undefined });
    this.linked.add(channelId, { kind: input.kind, parentId: input.parentId });
    let loaded = 0;
    let loadFailed = false;
    try {
      loaded = await loading;
    } catch (err) {
      this.deps.logger.warn({ err, channelId }, 'portal chat: could not load the recent messages');
      loadFailed = true;
    }
    // An empty place, or a history that did not load: the recovery after a restart starts from here.
    if ((await this.repo.channel(channelId))?.lastMessageId === null) {
      await this.repo.advance(
        channelId,
        SnowflakeUtil.generate({
          timestamp: new Date(this.deps.now().getTime() - CLOCK_MARGIN_MS),
        }).toString(),
      );
    }
    return { inserted: true, loaded, loadFailed };
  }

  /**
   * The channel of a ticket in the portal: its own webhook, the recent messages, its
   * people without Discord in memory. No audit and no note: it happens at every ticket. 'failed' when Discord refused
   * the webhook or the link could not be written: the ticket goes on on Discord, and the next try (a visit of its
   * page, the next start) waits LINK_RETRY_MS. 'failed' also for a closed ticket, which has no place.
   */
  linkTicket(channelId: string): Promise<PlaceLink> {
    return this.once(this.linking, channelId, async () => {
      if (await this.repo.channel(channelId)) return 'already';
      if (await this.repo.ticketClosed(channelId)) return 'failed';
      const now = this.deps.now().getTime();
      const failed = this.failedAt.get(channelId);
      if (failed !== undefined && now - failed < LINK_RETRY_MS) return 'failed';
      let hook: WebhookRef;
      try {
        hook = await this.deps
          .gateway()
          .createWebhook(channelId, webhookName(this.deps.brand), await this.deps.avatar());
      } catch (err) {
        this.deps.logger.warn({ err, channelId }, 'portal tickets: no webhook for a ticket');
        this.failedAt.set(channelId, now);
        return 'failed';
      }
      try {
        try {
          // The people first: the first page of the ticket may come as soon as the row exists.
          await this.linked.syncParticipants(channelId);
        } catch (err) {
          await this.deleteOrReport(channelId, hook.id);
          throw err;
        }
        const { inserted } = await this.attach({
          channelId,
          kind: 'ticket',
          parentId: null,
          hook,
          ownsHook: true,
          linkedBy: null,
        });
        this.failedAt.delete(channelId);
        if (!inserted) return 'already';
        // Closed meanwhile: the notice of the close came before the row and found nothing to take away.
        if (await this.repo.ticketClosed(channelId)) {
          await this.dropDeleted(channelId);
          return 'failed';
        }
        return 'linked';
      } catch (err) {
        this.deps.logger.warn({ err, channelId }, 'portal tickets: could not link a ticket');
        this.failedAt.set(channelId, now);
        return 'failed';
      }
    });
  }

  /**
   * The thread of a suggestion in the portal, when its page is opened: the webhook of the
   * forum, made once and kept in the row of the forum, with `thread_id`. The bot created the post, so it is a member of
   * the thread and Discord sends it the events of its messages. 'failed' without a webhook of the forum: after a refusal
   * no thread of that forum asks Discord again before LINK_RETRY_MS.
   */
  linkThread(threadId: string, forumId: string): Promise<PlaceLink> {
    return this.once(this.linking, threadId, async () => {
      if (await this.repo.channel(threadId)) return 'already';
      const hook = await this.forumHook(forumId);
      if (hook === null) return 'failed';
      const { inserted } = await this.attach({
        channelId: threadId,
        kind: 'suggestion',
        parentId: forumId,
        hook,
        ownsHook: false,
        linkedBy: null,
      });
      return inserted ? 'linked' : 'already';
    });
  }

  /**
   * A forum or a media channel: its row with the webhook its posts share, the list of its posts (active and archived),
   * the audit, then its posts in the background. When Discord does not list the posts, nothing stays.
   */
  private async linkForum(actor: Actor, forumId: string, hook: WebhookRef): Promise<LinkResult> {
    let inserted: boolean;
    try {
      inserted = await this.repo.insertChannel({
        channelId: forumId,
        kind: 'forum',
        parentId: null,
        webhookId: hook.id,
        webhookTokenEnc: this.vault.seal(forumId, hook.token),
        linkedBy: actor.identityId,
        linkedAt: this.deps.now(),
      });
    } catch (err) {
      await this.deleteOrReport(forumId, hook.id);
      throw err;
    }
    // Two Admins at once: the second webhook goes away.
    if (!inserted) {
      await this.deleteOrReport(forumId, hook.id);
      return { kind: 'already' };
    }
    this.linked.add(forumId, { kind: 'forum', parentId: null });
    let posts: PostInfo[];
    try {
      posts = await listForumPosts(this.deps.gateway(), forumId, null);
    } catch (err) {
      this.deps.logger.warn({ err, forumId }, 'portal forums: could not list the posts of a forum');
      await this.repo.deleteForum(forumId);
      this.linked.delete(forumId);
      await this.deleteOrReport(forumId, hook.id);
      throw new UserFacingError(bridgeStrings.forumListFailed);
    }
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'portal.channel.link',
      target: `<#${forumId}>`,
      details: { forum: true, posts: posts.length },
      allianceId: null,
    });
    this.loadPosts(forumId, posts);
    return { kind: 'forum', posts: posts.length };
  }

  /** The posts of a forum just linked, after the answer to the panel: see loadEveryPost. */
  private loadPosts(forumId: string, posts: readonly PostInfo[]): void {
    const load: ForumLoad = {
      done: 0,
      total: posts.length,
      failed: 0,
      cancelled: false,
      finished: Promise.resolve(),
    };
    this.forumLoads.set(forumId, load);
    load.finished = this.loadEveryPost(forumId, posts, load).finally(() => {
      if (this.forumLoads.get(forumId) === load) this.forumLoads.delete(forumId);
    });
  }

  /**
   * One post at a time, the newest first. One that fails stays out (the reading of the forums takes it again) and is
   * counted for the note of #bot-log at the end. An unlink, or the stop of the bot, ends it after the post on its way.
   */
  private async loadEveryPost(forumId: string, posts: readonly PostInfo[], load: ForumLoad): Promise<void> {
    const newest = [...posts].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    for (const post of newest) {
      if (this.stopping || load.cancelled) return;
      try {
        if ((await this.linkPost(forumId, post)) === 'failed') load.failed++;
      } catch (err) {
        load.failed++;
        this.deps.logger.warn({ err, forumId, postId: post.id }, 'portal forums: could not link a post');
      }
      load.done++;
    }
    // A cancelled load (an unlink, the stop of the bot) did not try every post: its count says nothing.
    if (load.failed === 0 || load.cancelled || this.stopping) return;
    try {
      await this.deps.audit.notify(bridgeStrings.postsNotLoaded(forumId, load.total, load.failed));
    } catch (err) {
      this.deps.logger.warn({ err, forumId }, 'portal chat: could not post the note');
    }
  }

  /**
   * A post of a linked forum in the portal: its place, with the webhook of the forum, and its row of forum_posts in one
   * transaction, then what it shows now. An active post: the bot joins it (D9) and its newest 100 messages are saved; an
   * archived one keeps its first message only until its page is opened or it comes back (loadHistory). `fresh`: a post
   * made just now (ThreadCreate): its first message is newer than its link, so its mentions push. 'failed': the forum is
   * not in the portal (any more) or has no webhook; 'already': the post was linked meanwhile.
   * `owner`: a post made from the portal, whose author is this person and not its webhook.
   */
  linkPost(
    forumId: string,
    info: PostInfo,
    opts: { fresh?: boolean; owner?: IdentityId } = {},
  ): Promise<PlaceLink> {
    return this.once(this.linking, info.id, async () => {
      if (await this.repo.channel(info.id)) return 'already';
      const forum = await this.repo.channel(forumId);
      if (forum?.kind !== 'forum' || forum.parentId !== null) return 'failed';
      // The forum may be unlinked right now: its row is never made again here, or it would stay as #suggestions would.
      const hook = await this.forumHook(forumId, false);
      if (hook === null) return 'failed';
      if (!info.archived) {
        try {
          await this.deps.gateway().joinThread(info.id);
        } catch (err) {
          // The post is saved anyway; the bot joins it at the next reading of the forum or when it comes back from archived.
          this.deps.logger.warn({ err, postId: info.id }, 'portal forums: could not join a post');
        }
      }
      const owner =
        opts.owner ?? (info.ownerId === null ? null : await this.deps.identities.byDiscord(info.ownerId));
      const { inserted, loadFailed } = await this.attach({
        channelId: info.id,
        kind: 'forum',
        parentId: forumId,
        hook,
        ownsHook: false,
        linkedBy: null,
        ...(opts.fresh ? { linkedAt: new Date(info.createdAt.getTime() - 1) } : {}),
        history: info.archived ? 'first' : 'latest',
        post: {
          forumId,
          title: info.title,
          ownerDiscordId: opts.owner === undefined ? info.ownerId : null,
          ownerIdentityId: owner,
          createdAt: info.createdAt,
          archivedAt: info.archivedAt,
          pinned: info.pinned,
          archived: info.archived,
          locked: info.locked,
          tagIds: info.tagIds,
          historyLoaded: false,
          searchText: searchTextOf(info.title, ''),
        },
      });
      if (!inserted) return 'already';
      if (!info.archived && !loadFailed) await this.repo.forumPosts.setHistoryLoaded(info.id);
      await this.repo.forumPosts.refreshSearch(info.id);
      this.deps.live.publish(forumEvent(forumId));
      return 'linked';
    });
  }

  /**
   * The newest 100 messages of a post that has its first one only: when its page is opened or it comes back. True when
   * they are saved (or were already); false when Discord did not give them (the page says so and offers a retry).
   */
  loadHistory(threadId: string): Promise<boolean> {
    return this.once(this.histories, threadId, async () => {
      const post = await this.repo.forumPosts.get(threadId);
      if (!post) return false;
      if (post.historyLoaded) return true;
      const now = this.deps.now().getTime();
      const failed = this.historyFailedAt.get(threadId);
      if (failed !== undefined && now - failed < HISTORY_RETRY_MS) return false;
      try {
        // In the queue of the post, which marks it loaded: a live message that came first already brought it.
        await this.inbox.loadHistory(threadId);
      } catch (err) {
        this.historyFailedAt.set(threadId, now);
        this.deps.logger.warn({ err, threadId }, 'portal forums: could not load the messages of a post');
        return false;
      }
      this.historyFailedAt.delete(threadId);
      return true;
    });
  }

  /** How far the background load of a forum is (Portal channels shows it); null when none is running. */
  forumProgress(forumId: string): { done: number; total: number } | null {
    const load = this.forumLoads.get(forumId);
    return load ? { done: load.done, total: load.total } : null;
  }

  /** Every background load of the posts of a forum has ended (the tests, the end-to-end seed, the stop of the bot). */
  async idle(): Promise<void> {
    await Promise.all([...this.forumLoads.values()].map((load) => load.finished));
  }

  /** The load of a forum stops after the post on its way; `wait`: until it has. */
  private async stopLoad(forumId: string, wait: boolean): Promise<void> {
    const load = this.forumLoads.get(forumId);
    if (!load) return;
    load.cancelled = true;
    if (wait) await load.finished;
  }

  /**
   * The webhook of a forum from its row, or made now (one per forum): with the row, or in place of one whose
   * token no longer opens. Null when Discord refused it or its row could not be written, and then for LINK_RETRY_MS: a
   * page opened again and again asks nothing. The outbox calls recreateWebhook itself and never waits here.
   * `create: false` (a forum an Admin linked): a forum whose row is gone is not made again, it answers null.
   */
  private forumHook(forumId: string, create = true): Promise<WebhookRef | null> {
    return this.once(this.forumHooks, create ? forumId : `existing:${forumId}`, async () => {
      const row = await this.repo.channel(forumId);
      if (row === null && !create) return null;
      if (row) {
        try {
          return this.vault.open(row);
        } catch (err) {
          if (!(err instanceof SecretBoxError)) throw err;
        }
      }
      const now = this.deps.now().getTime();
      const failed = this.failedAt.get(forumId);
      if (failed !== undefined && now - failed < LINK_RETRY_MS) return null;
      if (row) {
        try {
          const renewed = await this.recreateWebhook(forumId, row.webhookId);
          this.failedAt.delete(forumId);
          return renewed;
        } catch (err) {
          this.deps.logger.warn({ err, forumId }, 'portal forums: no new webhook for the forum');
          this.failedAt.set(forumId, now);
          return null;
        }
      }
      let hook: WebhookRef;
      try {
        hook = await this.deps
          .gateway()
          .createWebhook(forumId, webhookName(this.deps.brand), await this.deps.avatar());
      } catch (err) {
        this.deps.logger.warn({ err, forumId }, 'portal forums: no webhook for the forum');
        this.failedAt.set(forumId, now);
        return null;
      }
      let inserted: boolean;
      try {
        inserted = await this.repo.insertChannel({
          channelId: forumId,
          kind: 'suggestion',
          parentId: null,
          webhookId: hook.id,
          webhookTokenEnc: this.vault.seal(forumId, hook.token),
          linkedBy: null,
          linkedAt: this.deps.now(),
        });
      } catch (err) {
        this.deps.logger.warn({ err, forumId }, 'portal forums: could not keep the webhook of the forum');
        await this.deleteOrReport(forumId, hook.id);
        this.failedAt.set(forumId, now);
        return null;
      }
      this.failedAt.delete(forumId);
      if (!inserted) {
        await this.deleteOrReport(forumId, hook.id);
        const current = await this.repo.channel(forumId);
        return current ? this.vault.open(current) : null;
      }
      this.linked.add(forumId, { kind: 'suggestion', parentId: null });
      return hook;
    });
  }

  /**
   * At the start: every ticket not closed yet whose channel is not in the portal, one after the other. One
   * that fails does not stop the others; it tries again at a visit of its page after LINK_RETRY_MS, or at the next start.
   * A ticket whose channel is not on the server (deleted while the bot was off) is skipped without a warning; the job of
   * inactivity closes it. The stop of the bot ends the round after the ticket on its way.
   */
  linkOpenTickets(): Promise<number> {
    const run = this.linkEveryOpenTicket();
    this.openTickets = run;
    return run.finally(() => {
      if (this.openTickets === run) this.openTickets = null;
    });
  }

  private async linkEveryOpenTicket(): Promise<number> {
    // The cache of discord.js: empty (not filled yet) or unreadable, it cannot tell a deleted channel, and every ticket
    // is tried as before.
    const view = await this.deps
      .gateway()
      .permissionView()
      .catch(() => null);
    const known = view !== null && view.channels.size > 0 ? view.channels : null;
    let linked = 0;
    let skipped = 0;
    for (const channelId of await this.repo.unlinkedTicketChannels()) {
      if (this.stopping) break;
      if (known !== null && !known.has(channelId)) {
        skipped++;
        continue;
      }
      try {
        if ((await this.linkTicket(channelId)) === 'linked') linked++;
      } catch (err) {
        this.deps.logger.warn({ err, channelId }, 'portal tickets: could not link a ticket');
      }
    }
    if (linked > 0) this.deps.logger.info({ linked }, 'portal tickets: open tickets linked');
    if (skipped > 0)
      this.deps.logger.info({ skipped }, 'portal tickets: open tickets without a channel on Discord');
    return linked;
  }

  /** At the stop of the bot: no ticket and no post is linked after the one on its way, which ends first. */
  async stop(): Promise<void> {
    this.stopping = true;
    await Promise.all([this.openTickets?.catch(() => undefined), this.idle()]);
  }

  /**
   * Admins only: a channel of the chat, or a forum with its posts (its load stops first). The messages, reads, mutes,
   * uploads and cache rows of each place go with its row (cascades).
   */
  async unlink(actor: Actor, channelId: string): Promise<{ unlinked: boolean; notes: string[] }> {
    if (!actor.isAdmin) throw new UserFacingError(coreStrings.noPermission);
    const link = await this.repo.channel(channelId);
    if (link === null || !isAdminLinked(link)) return { unlinked: false, notes: [] };
    const forum = link.kind === 'forum';
    if (forum) await this.stopLoad(channelId, true);
    const notes: string[] = [];
    // false: the webhook was already deleted by hand, which is what we wanted.
    if (!(await this.deleteOrReport(channelId, link.webhookId)))
      notes.push(bridgeStrings.webhookNotDeleted(this.deps.brand));
    let posts = 0;
    if (forum) {
      const ids = await this.repo.deleteForum(channelId);
      for (const id of ids) this.linked.delete(id);
      posts = ids.length;
    } else {
      await this.repo.deleteChannel(channelId);
    }
    this.linked.delete(channelId);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'portal.channel.unlink',
      target: `<#${channelId}>`,
      details: forum ? { webhookDeleted: notes.length === 0, posts } : { webhookDeleted: notes.length === 0 },
      allianceId: null,
    });
    return { unlinked: true, notes };
  }

  /**
   * The webhook was deleted on Discord (or its token is refused): a new one, the old one deleted without waiting. A thread
   * writes with the webhook of its forum: the forum gets the new one, once for all its threads.
   * `failedId`: the webhook the caller saw fail. The threads of a forum send at the same time, each from the row it read:
   * when the owner has another webhook by now, that one is the answer and none is made.
   */
  async recreateWebhook(channelId: string, failedId?: string): Promise<WebhookRef> {
    const place = this.linked.place(channelId);
    const ownerId = place !== null && isThread(place) ? place.parentId : channelId;
    const hook = await this.once(this.recreating, ownerId, () => this.recreate(ownerId, failedId));
    if (ownerId === channelId) return hook;
    // A thread linked while the forum got a new webhook kept the copy of the old one (setWebhookFamily moves only the
    // rows that had the previous webhook): its row passes to the webhook of the forum now, only if it still has the one
    // that failed. Else every message would first be refused, and none could be edited.
    if (failedId !== undefined && failedId !== hook.id) {
      await this.repo.setWebhook(channelId, hook.id, this.vault.seal(channelId, hook.token), failedId);
    }
    return { ...hook, threadId: channelId };
  }

  private async recreate(ownerId: string, failedId: string | undefined): Promise<WebhookRef> {
    const owner = await this.repo.channel(ownerId);
    if (!owner) throw new Error(`channel ${ownerId} is not in the portal`);
    // Already replaced after the caller read its row (another thread of the forum asked first): the new one serves.
    if (failedId !== undefined && owner.webhookId !== failedId) return this.vault.open(owner);
    const hook = await this.deps
      .gateway()
      .createWebhook(ownerId, webhookName(this.deps.brand), await this.deps.avatar());
    const swapped = await this.repo
      .setWebhookFamily(ownerId, hook.id, (id) => this.vault.seal(id, hook.token), owner.webhookId)
      .catch(async (err: unknown) => {
        await this.deleteOrReport(ownerId, hook.id);
        throw err;
      });
    if (!swapped) {
      // Another process made a new webhook first, or the place was unlinked meanwhile: ours is one too many.
      await this.deleteOrReport(ownerId, hook.id);
      const current = await this.repo.channel(ownerId);
      if (!current) throw new Error(`channel ${ownerId} is not in the portal`);
      return this.vault.open(current);
    }
    void this.deleteOrReport(ownerId, owner.webhookId);
    await this.deps.audit.notify(bridgeStrings.webhookRecreated(ownerId));
    return hook;
  }

  /**
   * Deletes a webhook of ours. A failure is reported, never swallowed: a webhook left behind counts toward the 15 of the
   * channel and the next link could fail for it. Returns false when it could not be deleted.
   */
  private async deleteOrReport(channelId: string, webhookId: string): Promise<boolean> {
    try {
      await this.deps.gateway().deleteWebhook(webhookId);
      return true;
    } catch (err) {
      this.deps.logger.warn({ err, channelId, webhookId }, 'portal chat: could not delete a webhook');
      // The note must never replace the error of the caller.
      try {
        await this.deps.audit.notify(bridgeStrings.webhookLeft(this.deps.brand, channelId, webhookId));
      } catch (noteErr) {
        this.deps.logger.warn({ err: noteErr, channelId, webhookId }, 'portal chat: could not post the note');
      }
      return false;
    }
  }

  /**
   * At the start: the channels that were deleted on Discord while the bot was off leave the portal. The threads are
   * not in the view of the permissions: a post deleted meanwhile goes at the first visit of its page.
   */
  async dropMissing(): Promise<string[]> {
    const view = await this.deps.gateway().permissionView();
    // The view comes from the cache of discord.js: empty (server unavailable), it would delete everything. Said in
    // #bot-log too, once per start.
    if (view.channels.size === 0) {
      this.deps.logger.warn('portal chat: the server has no channels in the cache, no channel is dropped');
      await this.deps.audit.notify(bridgeStrings.dropMissingNoCache);
      return [];
    }
    const places = (await this.repo.allChannels()).filter((c) => !isThread(c));
    const gone = places.filter((c) => !view.channels.has(c.channelId));
    // The share counts what an Admin linked (channels of the chat and forums) only: the tickets come and go (those
    // deleted while the bot was off would stop the drop at every start), and many open tickets would hide a partial cache.
    const chat = places.filter((c) => isAdminLinked(c));
    const chatGone = gone.filter((c) => isAdminLinked(c));
    if (chat.length >= 2 && chatGone.length * 2 > chat.length) {
      this.deps.logger.warn(
        { missing: chatGone.length, linked: chat.length },
        'portal chat: more than half of the linked channels are missing, none is dropped (the next start looks again)',
      );
      await this.deps.audit.notify(bridgeStrings.dropMissingTooMany(chatGone.length, chat.length));
      return [];
    }
    for (const c of gone) await this.dropDeleted(c.channelId);
    return gone.map((c) => c.channelId);
  }

  /** The channel was deleted on Discord, or the ticket closed: it leaves the portal with what it had. */
  async dropDeleted(channelId: string): Promise<void> {
    const link = await this.repo.channel(channelId);
    // Already gone (the close of a ticket and the event of Discord race): nothing left, nothing to tell.
    if (link === null) {
      this.linked.delete(channelId);
      return;
    }
    // A forum takes its posts with it, in one transaction; a load of its posts still running stops.
    if (isForumRow(link)) {
      await this.stopLoad(channelId, false);
      for (const id of await this.repo.deleteForum(channelId)) this.linked.delete(id);
    } else {
      await this.repo.deleteChannel(channelId);
    }
    this.linked.delete(channelId);
    if (isForumPost(link)) this.deps.live.publish(forumEvent(link.parentId));
    // A ticket closes every day and a post can go: no note, no audit.
    if (!isAdminLinked(link)) return;
    await this.deps.audit.notify(bridgeStrings.channelDeleted(channelId));
    await this.deps.audit.record(
      {
        actorId: null,
        action: 'portal.channel.unlink',
        target: `<#${channelId}>`,
        details: { reason: 'deleted' },
        allianceId: null,
      },
      { notify: false },
    );
  }
}
