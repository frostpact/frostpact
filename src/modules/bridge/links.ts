import { PermissionFlagsBits, SnowflakeUtil } from 'discord.js';
import { ALL_PERMISSIONS, computePermissions } from '../../core/discordPermissions.ts';
import { UserFacingError } from '../../core/errors.ts';
import {
  ChannelGoneError,
  MissingPermissionsError,
  TooManyWebhooksError,
} from '../../core/gateway/errors.ts';
import type { PermissionView, ViewChannel, ViewChannelType, WebhookRef } from '../../core/gateway/types.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { Actor } from '../../core/permissions.ts';
import { SecretBoxError } from '../../core/secretBox.ts';
import { coreStrings } from '../../core/strings.ts';
import type { BridgeDeps } from './deps.ts';
import type { BridgeInbox } from './inbox.ts';
import type { LinkedChannels } from './linked.ts';
import type { BridgeRepo, PortalChannelRow } from './repo.ts';
import { bridgeStrings, webhookName } from './strings.ts';
import type { WebhookVault } from './vault.ts';

/** How far before the link the recovery of an empty channel starts: a clock a little ahead must not skip messages. */
const CLOCK_MARGIN_MS = 10_000;
const LINKABLE: ReadonlySet<ViewChannelType> = new Set(['text', 'announcement']);

export type LinkResult = { kind: 'linked'; loaded: number; notes: string[] } | { kind: 'already' };
export type PlaceLink = 'linked' | 'already' | 'failed';
/** After a link that failed, the next try waits this long. */
export const LINK_RETRY_MS = 5 * 60_000;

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
  /** Set by stop(): the link of the open tickets ends after the one on its way. */
  private stopping = false;
  /** The link of the open tickets on its way, for stop() to wait. */
  private openTickets: Promise<number> | null = null;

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
  }): Promise<{ inserted: boolean; loaded: number; loadFailed: boolean }> {
    const { channelId, hook } = input;
    const drop = async () => {
      if (input.ownsHook) await this.deleteOrReport(channelId, hook.id);
    };
    let inserted: boolean;
    try {
      inserted = await this.repo.insertChannel({
        channelId,
        kind: input.kind,
        parentId: input.parentId,
        webhookId: hook.id,
        webhookTokenEnc: this.vault.seal(channelId, hook.token),
        linkedBy: input.linkedBy,
        // What the place had before its link counts as older than the link (the card of a ticket and the
        // history push nothing), also with the clock of the VPS behind Discord's: never before the webhook was made,
        // on the clock of Discord (its id is a snowflake). For a webhook made before (a forum) the clock of the bot wins.
        linkedAt: new Date(Math.max(this.deps.now().getTime(), SnowflakeUtil.timestampFrom(hook.id))),
      });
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
    const loading = this.inbox.load(channelId, () => gateway.latestMessages(channelId, 100));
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
   * The webhook of a forum from its row, or made now (one per forum): with the row, or in place of one whose
   * token no longer opens. Null when Discord refused it or its row could not be written, and then for LINK_RETRY_MS: a
   * page opened again and again asks nothing. The outbox calls recreateWebhook itself and never waits here.
   */
  private forumHook(forumId: string): Promise<WebhookRef | null> {
    return this.once(this.forumHooks, forumId, async () => {
      const row = await this.repo.channel(forumId);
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
          this.deps.logger.warn({ err, forumId }, 'portal suggestions: no new webhook for the forum');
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
        this.deps.logger.warn({ err, forumId }, 'portal suggestions: no webhook for the forum');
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
        this.deps.logger.warn(
          { err, forumId },
          'portal suggestions: could not keep the webhook of the forum',
        );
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

  /** At the stop of the bot: no ticket is linked after this one, and the one on its way ends first. */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.openTickets?.catch(() => undefined);
  }

  /** Admins only. The messages, reads, mutes, uploads and cache rows of the channel go with the row (cascades). */
  async unlink(actor: Actor, channelId: string): Promise<{ unlinked: boolean; notes: string[] }> {
    if (!actor.isAdmin) throw new UserFacingError(coreStrings.noPermission);
    const link = await this.repo.channel(channelId);
    if (link?.kind !== 'linked') return { unlinked: false, notes: [] };
    const notes: string[] = [];
    // false: the webhook was already deleted by hand, which is what we wanted.
    if (!(await this.deleteOrReport(channelId, link.webhookId)))
      notes.push(bridgeStrings.webhookNotDeleted(this.deps.brand));
    await this.repo.deleteChannel(channelId);
    this.linked.delete(channelId);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'portal.channel.unlink',
      target: `<#${channelId}>`,
      details: { webhookDeleted: notes.length === 0 },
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
    const ownerId = place?.kind === 'suggestion' && place.parentId !== null ? place.parentId : channelId;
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
    const places = (await this.repo.allChannels()).filter(
      (c) => !(c.kind === 'suggestion' && c.parentId !== null),
    );
    const gone = places.filter((c) => !view.channels.has(c.channelId));
    // The share counts the channels of the chat only: the tickets come and go (those deleted while the bot was off
    // would stop the drop at every start), and many open tickets would hide a partial cache.
    const chat = places.filter((c) => c.kind === 'linked');
    const chatGone = gone.filter((c) => c.kind === 'linked');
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
    // A forum takes its threads with it.
    if (link.kind === 'suggestion' && link.parentId === null) {
      for (const id of await this.repo.threadsOf(channelId)) {
        await this.repo.deleteChannel(id);
        this.linked.delete(id);
      }
    }
    await this.repo.deleteChannel(channelId);
    this.linked.delete(channelId);
    // A ticket closes every day and a post can go: no note, no audit.
    if (link.kind !== 'linked') return;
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
