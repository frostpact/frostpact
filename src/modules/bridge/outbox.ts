import { SnowflakeUtil, type MessageMentionOptions } from 'discord.js';
import { isUniqueViolation } from '../../core/db/errors.ts';
import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import {
  ChannelGoneError,
  MissingPermissionsError,
  ThreadArchivedError,
  ThreadLockedError,
  TooManyWebhooksError,
  WebhookGoneError,
} from '../../core/gateway/errors.ts';
import { IdentityLeakError, neutralizeIdentityTokens } from '../../core/gateway/userIds.ts';
import type {
  DiscordChatMessage,
  WebhookFile,
  WebhookPayload,
  WebhookRef,
} from '../../core/gateway/types.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import { SecretBoxError } from '../../core/secretBox.ts';
import type { BridgeDeps } from './deps.ts';
import { DiscordUnavailableError } from './errors.ts';
import { isForumPost } from './kinds.ts';
import { chatEvent, forumEvent } from './live.ts';
import type { ChannelLinks } from './links.ts';
import { KeyedQueue } from './queue.ts';
import type { BridgeMessageRow, BridgeRepo, NewPortalMessage, PortalChannelRow } from './repo.ts';
import { bridgeStrings } from './strings.ts';
import type { WebhookVault } from './vault.ts';

export const SEND_ATTEMPTS = 3;
/** The waits after the first and the second failure. */
export const RETRY_WAITS_MS = [2_000, 8_000] as const;
/** The wait before the one new attempt of an edit or a delete (idempotent: a new attempt cannot do harm). */
const EDIT_RETRY_WAIT_MS = 500;
/** How far before an attempt the search for a lost answer starts: a clock a little ahead must not skip the message. */
const CLOCK_MARGIN_MS = 10_000;

export interface DeliveryOptions {
  /** webhookUsername of the author. */
  username: string;
  /** The reply line (replyPrefix), or ''. */
  prefix: string;
  allowedMentions: MessageMentionOptions;
}

/** The images of a message: the uploads of the portal. */
export interface OutboxFiles {
  filesFor(messageId: number): Promise<WebhookFile[]>;
  release(messageId: number): Promise<void>;
}

export interface OutboxDeps {
  deps: BridgeDeps;
  repo: BridgeRepo;
  vault: WebhookVault;
  links: ChannelLinks;
  files: OutboxFiles;
  /** The wait after which a job of a channel no longer holds its queue (JOB_TIMEOUT_MS; the tests shorten it). */
  jobTimeoutMs?: number;
}

const statusOf = (err: unknown): number | undefined => {
  const status = (err as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
};

/**
 * A refusal that a new attempt does not change: the guard against identities in a webhook, no permission in the
 * channel, too many webhooks to make a new one, a 4xx other than 429 (which the REST client waits out).
 */
export function permanent(err: unknown): boolean {
  if (
    err instanceof IdentityLeakError ||
    err instanceof MissingPermissionsError ||
    err instanceof TooManyWebhooksError ||
    err instanceof ThreadArchivedError ||
    err instanceof ThreadLockedError
  ) {
    return true;
  }
  const status = statusOf(err);
  return status !== undefined && status >= 400 && status < 500 && status !== 429;
}

/** The answer may have been lost after Discord took the message (a network error, a timeout, a 5xx). */
export function ambiguous(err: unknown): boolean {
  if (permanent(err) || err instanceof WebhookGoneError || err instanceof ChannelGoneError) return false;
  const status = statusOf(err);
  return status === undefined || status >= 500;
}

/**
 * A failure that a new attempt may cure (no answer, a 5xx): not a refusal, not a webhook or channel gone. A 429 never
 * gets here: the REST client of discord.js waits it out before it answers.
 */
const transient = ambiguous;

/**
 * The portal into Discord: a row `sending`, then the webhook of the channel, one message at a time
 * per channel and in order, three attempts, then `failed` with Retry and Delete in the portal.
 */
export class BridgeOutbox {
  private readonly queue: KeyedQueue;
  private readonly deps: BridgeDeps;
  private readonly repo: BridgeRepo;
  private readonly vault: WebhookVault;
  private readonly links: ChannelLinks;
  private readonly files: OutboxFiles;
  private stopped = false;
  private wake: () => void = () => undefined;
  private readonly woken = new Promise<void>((resolve) => (this.wake = resolve));

  constructor(d: OutboxDeps) {
    this.deps = d.deps;
    this.repo = d.repo;
    this.vault = d.vault;
    this.links = d.links;
    this.files = d.files;
    this.queue = new KeyedQueue({
      timeoutMs: d.jobTimeoutMs,
      onTimeout: (channelId, ms) =>
        this.deps.logger.warn(
          { channelId, ms },
          'portal chat: a job of the channel took too long, the next one starts',
        ),
    });
  }

  async send(
    m: NewPortalMessage,
    opts: DeliveryOptions,
    before: (row: BridgeMessageRow) => Promise<void> = async () => {},
  ): Promise<BridgeMessageRow> {
    const row = await this.repo.insertFromPortal(m);
    try {
      // The images go with the row before the delivery can read them.
      await before(row);
    } catch (err) {
      await this.repo.deleteMessage(row.id);
      throw err;
    }
    this.deps.live.publish(chatEvent('message', row));
    this.enqueue(row, opts);
    return row;
  }

  async retry(rowId: number, opts: DeliveryOptions): Promise<BridgeMessageRow> {
    const row = await this.repo.markSending(rowId);
    if (!row) throw new UserFacingError(bridgeStrings.notFailed, { key: ERROR_KEYS.chatNotFailed });
    this.deps.live.publish(chatEvent('edit', row));
    this.enqueue(row, opts);
    return row;
  }

  /** The delivery runs after the answer to the portal; an error outside the attempts (the database) is logged. */
  private enqueue(row: BridgeMessageRow, opts: DeliveryOptions): void {
    this.queue
      .run(row.channelId, () => this.deliver(row.id, opts))
      .catch((err: unknown) =>
        this.deps.logger.error({ err, rowId: row.id }, 'portal message: delivery crashed'),
      );
  }

  private async deliver(rowId: number, opts: DeliveryOptions): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const row = await this.repo.message(rowId);
      // Deleted while it waited, or a second Retry already took it.
      if (row?.status !== 'sending') return;
      // The bot is stopping: the row stays `sending` and the next start fails it (failStuck).
      if (this.stopped) return;
      const link = await this.repo.channel(row.channelId);
      if (!link) return; // unlinked: the cascade took the row
      // A closed post of a forum opens before the first attempt; Discord opening it with the message is the fallback
      // (inThread).
      if (attempt === 1) await this.openClosedPost(link);
      let sent;
      // Where the search for a lost answer starts: before this attempt, with the margin of the clock.
      const since = SnowflakeUtil.generate({
        timestamp: new Date(this.deps.now().getTime() - CLOCK_MARGIN_MS),
      }).toString();
      // What the person typed by hand as a token is masked: the guard of the webhook would refuse it.
      const sentContent = neutralizeIdentityTokens(`${opts.prefix}${row.content}`);
      try {
        const payload: WebhookPayload = {
          content: sentContent,
          username: opts.username,
          files: await this.files.filesFor(row.id),
          allowedMentions: opts.allowedMentions,
        };
        sent = await this.withWebhook(link, (hook) => this.deps.gateway().executeWebhook(hook, payload));
      } catch (err) {
        if (err instanceof ChannelGoneError) return void (await this.links.dropDeleted(row.channelId));
        // Unlinked while the message waited for a new webhook: the row went with the channel, nothing is left to do.
        if (!(await this.repo.channel(row.channelId))) {
          this.deps.logger.info(
            { rowId, channelId: row.channelId },
            'portal message: the channel was unlinked',
          );
          return;
        }
        // The answer may have been lost after Discord took the message: look before sending it again.
        if (ambiguous(err)) {
          const found = await this.findSent(row, sentContent, opts.username, since).catch(
            (lookErr: unknown) => {
              this.deps.logger.warn(
                { err: lookErr, rowId },
                'portal message: could not look for the message',
              );
              return null;
            },
          );
          if (found) return void (await this.saveSent(row, found));
        }
        if (err instanceof ThreadLockedError && isForumPost(link)) await this.lockedMeanwhile(link);
        if (attempt >= SEND_ATTEMPTS || permanent(err)) {
          this.deps.logger.warn({ err, rowId, channelId: row.channelId, attempt }, 'portal message not sent');
          const failed = await this.repo.markFailed(row.id);
          if (failed) this.deps.live.publish(chatEvent('edit', failed));
          return;
        }
        await this.pause(RETRY_WAITS_MS[attempt - 1]!);
        continue;
      }
      // The message is on Discord: from here a new attempt would be a duplicate, so nothing below sends again.
      await this.saveSent(row, sent);
      return;
    }
  }

  /** A wait that `stop()` cuts short. */
  /** A closed post of a linked forum that is not locked opens before the message goes: a refusal is only a warning. */
  private async openClosedPost(link: PortalChannelRow): Promise<void> {
    if (!isForumPost(link)) return;
    const post = await this.repo.forumPosts.get(link.channelId);
    if (!post?.archived || post.locked) return;
    try {
      // The row may not know a lock yet (set while the bot was off, or an event lost): the bot, with Manage Threads,
      // would open a post the moderators closed. Discord says; the message then meets the lock and fails
      // (lockedMeanwhile). The read skips the cache of discord.js, which keeps an archived post for hours.
      const now = await this.deps.gateway().getPost(link.channelId, { fresh: true });
      if (now === null || now.locked) return;
      await this.deps.gateway().updatePost(link.channelId, { archived: false });
    } catch (err) {
      this.deps.logger.warn(
        { err, channelId: link.channelId },
        'portal forums: could not open a closed post',
      );
    }
  }

  /**
   * Discord refused the message because the post was locked meanwhile: the portal marks it at once and its page reads it
   * again ("This post is locked"), before the event of Discord comes.
   */
  private async lockedMeanwhile(link: PortalChannelRow & { parentId: string }): Promise<void> {
    await this.repo.forumPosts.setLocked(link.channelId);
    this.deps.live.publish(forumEvent(link.parentId));
  }

  private async pause(ms: number): Promise<void> {
    await Promise.race([this.deps.sleep(ms), this.woken]);
  }

  /**
   * A message of our webhook (as it is now), with this name and text, written since `since` and not saved yet: the
   * one whose answer was lost. The lower limit is not `last_message_id`: the event of Discord for this very message
   * may already have moved it past the message.
   */
  private async findSent(
    row: BridgeMessageRow,
    content: string,
    username: string,
    since: string,
  ): Promise<DiscordChatMessage | null> {
    const link = await this.repo.channel(row.channelId);
    if (!link) return null;
    const { messages } = await this.deps.gateway().messagesAfter(row.channelId, since, 100);
    for (const m of messages.reverse()) {
      if (
        m.webhookId !== link.webhookId ||
        m.authorName !== username ||
        m.content.trim() !== content.trim()
      ) {
        continue;
      }
      if (await this.repo.byDiscordId(m.id)) continue;
      return m;
    }
    return null;
  }

  /**
   * The first message of a new post, with the webhook of its forum (a webhook gone is made again once, as for a message).
   * One attempt: a POST sent again after a lost answer would make a second post.
   */
  async createPost(forum: PortalChannelRow, payload: WebhookPayload): Promise<DiscordChatMessage> {
    return this.withWebhook(forum, (hook) => this.deps.gateway().executeWebhook(hook, payload));
  }

  /**
   * A message of the portal already on Discord (the first one of a post made from the portal): its row, `sent` at once,
   * in the queue of its place. The copy that the event of Discord or the link may have saved goes, as in saveSent.
   */
  async adopt(m: NewPortalMessage, sent: DiscordChatMessage): Promise<BridgeMessageRow> {
    return this.queue.run(m.channelId, async () => {
      const row = await this.repo.insertFromPortal(m);
      const saved = await this.markSentOrTakeOver(row, sent);
      if (!saved) throw new Error('the first message of the post was not saved');
      await this.repo.advance(m.channelId, sent.id);
      this.deps.live.publish(chatEvent('message', saved));
      return saved;
    });
  }

  /**
   * Marks the row sent. The event of Discord (or the recovery) may have saved this message first: our row, with its
   * author, reply and text, stays and the copy of Discord goes. Null: the row is gone (the person deleted it).
   */
  private async markSentOrTakeOver(
    row: BridgeMessageRow,
    sent: { id: string; attachments: BridgeMessageRow['attachments']; embeds: BridgeMessageRow['embeds'] },
  ): Promise<BridgeMessageRow | null> {
    const found = { discordMessageId: sent.id, attachments: sent.attachments, embeds: sent.embeds };
    try {
      return await this.repo.markSent(row.id, found);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const { row: ours, twin } = await this.repo.markSentOverTwin(row.id, found);
      if (twin) this.deps.live.publish(chatEvent('delete', twin));
      return ours;
    }
  }

  private async saveSent(
    row: BridgeMessageRow,
    sent: { id: string; attachments: BridgeMessageRow['attachments']; embeds: BridgeMessageRow['embeds'] },
  ): Promise<void> {
    const saved = await this.markSentOrTakeOver(row, sent);
    // The person deleted it while Discord took it: it goes on Discord too.
    if (!saved) {
      await this.deleteOnDiscord(row.channelId, sent.id, true).catch((err: unknown) =>
        this.deps.logger.warn(
          { err, channelId: row.channelId },
          'portal message: could not delete a message',
        ),
      );
      return;
    }
    await this.repo.advance(row.channelId, sent.id);
    await this.files.release(row.id);
    this.deps.live.publish(chatEvent('message', saved));
  }

  /**
   * A call with the webhook of the channel. A webhook deleted by hand, or a token that no longer opens (a rotated
   * DISCORD_CLIENT_SECRET), gets a new webhook once; a second failure reaches the caller.
   */
  private async withWebhook<T>(link: PortalChannelRow, call: (hook: WebhookRef) => Promise<T>): Promise<T> {
    let hook: WebhookRef | null = null;
    try {
      hook = this.vault.open(link);
    } catch (err) {
      if (!(err instanceof SecretBoxError)) throw err;
    }
    if (hook !== null) {
      try {
        return await this.inThread(hook, call);
      } catch (err) {
        if (!(err instanceof WebhookGoneError)) throw err;
      }
    }
    return this.inThread(await this.links.recreateWebhook(link.channelId, link.webhookId), call);
  }

  /**
   * A thread archived by Discord after days without messages: `thread_id` opens it again (documented by Discord, not
   * proved); when Discord answers 50083 all the same, the bot opens it (Manage Threads) and the call runs once more.
   * A second refusal reaches the caller, as a permanent one.
   */
  private async inThread<T>(hook: WebhookRef, call: (hook: WebhookRef) => Promise<T>): Promise<T> {
    try {
      return await call(hook);
    } catch (err) {
      if (!(err instanceof ThreadArchivedError) || hook.threadId === undefined) throw err;
      // A post locked and archived stays locked: updatePost would open it, and a locked post is a refusal.
      const post = await this.deps.gateway().getPost(hook.threadId, { fresh: true });
      if (post?.locked) throw new ThreadLockedError(hook.threadId);
      if (!(await this.deps.gateway().updatePost(hook.threadId, {}))) throw err;
      return call(hook);
    }
  }

  async edit(
    rowId: number,
    content: string,
    mentioned: readonly IdentityId[],
    opts: Pick<DeliveryOptions, 'prefix' | 'allowedMentions'>,
  ): Promise<BridgeMessageRow> {
    const notEditable = () =>
      new UserFacingError(bridgeStrings.notEditable, { key: ERROR_KEYS.chatNotEditable });
    const known = await this.repo.message(rowId);
    if (!known) throw notEditable();
    return this.queue.run(known.channelId, async () => {
      const row = await this.repo.message(rowId);
      if (row?.status !== 'sent' || !row.viaPortal || row.discordMessageId === null) throw notEditable();
      const link = await this.repo.channel(row.channelId);
      if (!link) throw notEditable();
      const discordId = row.discordMessageId;
      let result: DiscordChatMessage | null;
      try {
        // Only the webhook that wrote the message can edit it: a new one (after a recreation) cannot, so none is made.
        const hook = this.vault.open(link);
        result = await this.once(() =>
          this.inThread(hook, (h) =>
            this.deps.gateway().editWebhookMessage(h, discordId, {
              content: neutralizeIdentityTokens(`${opts.prefix}${content}`),
              allowedMentions: opts.allowedMentions,
            }),
          ),
        );
      } catch (err) {
        if (err instanceof WebhookGoneError || err instanceof SecretBoxError) throw notEditable();
        if (err instanceof ChannelGoneError) {
          await this.links.dropDeleted(row.channelId);
          throw new UserFacingError(bridgeStrings.messageGone, { key: ERROR_KEYS.chatMessageGone });
        }
        if (permanent(err)) throw notEditable();
        throw new DiscordUnavailableError(err);
      }
      if (result === null) {
        // Null is also what Discord answers for a message of another webhook: the row goes only if it is truly gone.
        const still = await this.once(() => this.deps.gateway().chatMessage(row.channelId, discordId)).catch(
          (err: unknown) => {
            // A refusal (no access to the channel) is not "try again": the message cannot be told gone either.
            throw permanent(err) ? notEditable() : new DiscordUnavailableError(err);
          },
        );
        if (still) throw notEditable();
        const gone = await this.repo.deleteMessage(row.id);
        if (gone) this.deps.live.publish(chatEvent('delete', gone));
        throw new UserFacingError(bridgeStrings.messageGone, { key: ERROR_KEYS.chatMessageGone });
      }
      const saved = await this.repo.editContent(row.id, content, mentioned, this.deps.now());
      if (!saved) throw new UserFacingError(bridgeStrings.messageGone, { key: ERROR_KEYS.chatMessageGone });
      this.deps.live.publish(chatEvent('edit', saved));
      return saved;
    });
  }

  /**
   * The row is deleted after Discord has deleted the message; Discord not answering leaves both as they were. A message
   * that never reached Discord loses its row at once, outside the queue: the delivery reads the row before every
   * attempt, and one that was already on its way is deleted on Discord when it comes back (saveSent).
   */
  async remove(rowId: number): Promise<BridgeMessageRow | null> {
    const known = await this.repo.message(rowId);
    if (!known) return null;
    if (known.discordMessageId === null) {
      // Conditional: the delivery may have saved the Discord id since the read; then it goes through the queue.
      const gone = await this.repo.deleteUndelivered(known.id);
      if (gone) return this.afterDrop(gone);
    }
    return this.queue.run(known.channelId, async () => {
      const row = await this.repo.message(rowId);
      if (!row) return null;
      if (row.discordMessageId !== null) {
        try {
          const { channelId, discordMessageId, viaPortal } = row;
          await this.once(() => this.deleteOnDiscord(channelId, discordMessageId, viaPortal));
        } catch (err) {
          if (err instanceof ChannelGoneError) {
            await this.links.dropDeleted(row.channelId);
            return row;
          }
          if (permanent(err)) {
            throw new UserFacingError(bridgeStrings.notDeletable, { key: ERROR_KEYS.chatNotDeletable });
          }
          throw new DiscordUnavailableError(err);
        }
      }
      return this.dropRow(row.id);
    });
  }

  private async dropRow(id: number): Promise<BridgeMessageRow | null> {
    const gone = await this.repo.deleteMessage(id);
    return gone ? this.afterDrop(gone) : null;
  }

  private async afterDrop(gone: BridgeMessageRow): Promise<BridgeMessageRow> {
    await this.files.release(gone.id);
    this.deps.live.publish(chatEvent('delete', gone));
    return gone;
  }

  /** An edit or a delete can be repeated: one new attempt on a failure that may pass, before the person is told. */
  private async once<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      if (!transient(err)) throw err;
      await this.pause(EDIT_RETRY_WAIT_MS);
      return call();
    }
  }

  /**
   * A message of the portal in a linked channel goes with its webhook, and with the bot (Manage Messages) when the
   * webhook cannot or refuses: a message of a webhook that was recreated is not the new one's to delete. Any other message goes
   * with the bot. A message that no longer exists is not an error.
   */
  async deleteOnDiscord(channelId: string, discordMessageId: string, viaPortal: boolean): Promise<void> {
    const gateway = this.deps.gateway();
    const link = viaPortal ? await this.repo.channel(channelId) : null;
    if (link) {
      try {
        const hook = this.vault.open(link);
        if (await this.inThread(hook, (h) => gateway.deleteWebhookMessage(h, discordMessageId))) return;
      } catch (err) {
        // A webhook that is gone, a token that does not open, or any refusal that a new attempt does not change (a thread
        // locked or archived, a 50001, a 403 for a message of an older webhook): the bot can, else the
        // message stays on Discord.
        if (!(err instanceof WebhookGoneError) && !(err instanceof SecretBoxError) && !permanent(err))
          throw err;
      }
    }
    await gateway.deleteMessage(channelId, discordMessageId);
  }

  /** At the start, the messages that were on their way are failed: the person decides on Retry. */
  async failStuck(): Promise<number> {
    const rows = await this.repo.failStuck();
    for (const row of rows) this.deps.live.publish(chatEvent('edit', row));
    return rows.length;
  }

  /**
   * The bot is stopping: the waits between attempts end, no new attempt starts and the rows still `sending` stay so
   * (failStuck fails them at the next start). The attempt on its way finishes.
   */
  stop(): void {
    this.stopped = true;
    this.wake();
  }

  idle(): Promise<void> {
    return this.queue.idle();
  }
}
