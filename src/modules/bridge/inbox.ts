import { SnowflakeUtil } from 'discord.js';
import type { AllianceRoleRef } from '../../core/actor.ts';
import type { AuditLog } from '../../core/audit.ts';
import { MissingPermissionsError } from '../../core/gateway/errors.ts';
import type { DiscordChatMessage, GuildGateway } from '../../core/gateway/types.ts';
import type { IdentityRepo } from '../../core/identity/identityRepo.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { LiveBus } from '../../core/live.ts';
import type { Logger } from '../../core/logger.ts';
import { expectedRoleIds } from '../members/roles.ts';
import type { ChannelAccess } from './access.ts';
import { isForumPost, isForumRow, isThread } from './kinds.ts';
import type { LinkedChannels } from './linked.ts';
import { chatEvent, forumEvent } from './live.ts';
import { KeyedQueue } from './queue.ts';
import type { BridgeRepo, ReactionChange } from './repo.ts';
import { bridgeStrings } from './strings.ts';
import { mentionedByName } from './stored.ts';

export const CATCH_UP_MAX = 500;
/** The people of the portal who see a channel are read again after a minute. */
const AUDIENCE_MS = 60_000;
/** The recovery of one channel (up to 500 messages, Discord's pages) has a longer wait than a live event. */
const RECOVERY_TIMEOUT_MS = 10 * 60_000;

export interface InboxDeps {
  repo: BridgeRepo;
  access: ChannelAccess;
  linked: LinkedChannels;
  identities: IdentityRepo;
  allianceRoles: () => Promise<AllianceRoleRef[]>;
  gateway: () => GuildGateway;
  live: LiveBus;
  audit: AuditLog;
  logger: Logger;
  now: () => Date;
  /** When the process started: what our webhook wrote after it may still be on its way to the queue. */
  startedAt: Date;
  /** The wait after which a job of a channel no longer holds its queue (JOB_TIMEOUT_MS; the tests shorten it). */
  jobTimeoutMs?: number;
}

/**
 * Discord into the portal: the messages of the linked channels are saved, changed and deleted as
 * on Discord, and every change goes on the live bus for the streams of the portal.
 */
export class BridgeInbox {
  private readonly deps: InboxDeps;
  private readonly queue: KeyedQueue;
  /** Set from hold() (or the start of the catch-up) until the catch-up has listed the channels. */
  private listing: Promise<void> | null = null;
  private letGo: () => void = () => undefined;
  /**
   * The channels whose recovery has sent its read to Discord, and the messages that read saved (once, after the start).
   * Assumed, not verified on Discord: it sends a reaction after counting it, so one heard before the read of its channel
   * is already in the count that read saved, and is not counted again.
   */
  private readonly readSent = new Set<string>();
  private readonly recovered = new Set<string>();
  private audience = new Map<
    string,
    { at: number; people: { identityId: IdentityId; nickname: string }[] }
  >();

  constructor(deps: InboxDeps) {
    this.deps = deps;
    this.queue = new KeyedQueue({
      timeoutMs: deps.jobTimeoutMs,
      onTimeout: (channelId, ms) =>
        deps.logger.warn(
          { channelId, ms },
          'portal chat: a job of the channel took too long, the next one starts',
        ),
    });
  }

  /**
   * One event after the other for each channel, in the order they came (a delete or an edit must not pass the creation
   * of the same message). The failure of one event goes to who asked and does not stop the next ones; one that hangs
   * stops holding the channel after its wait.
   */
  private async enqueue<T>(channelId: string, work: () => Promise<T>, recovery = false): Promise<T> {
    // The catch-up lists the channels first: what arrives meanwhile waits to take its place behind the recovery.
    if (!recovery && this.listing) await this.listing;
    return this.queue.run(channelId, work, recovery ? RECOVERY_TIMEOUT_MS : undefined);
  }

  created(m: DiscordChatMessage, opts: { catchUp?: boolean } = {}): Promise<'saved' | 'own' | 'ignored'> {
    return this.enqueue(m.channelId, async () => {
      // A post the start-up catch-up left alone (archived): what it got while the bot was off comes before this one.
      await this.recoverSkipped(m.channelId);
      // A post without its history (archived at its link, or its load failed): the history comes before this one too.
      const place = this.deps.linked.place(m.channelId);
      if (place !== null && isForumPost(place)) await this.fillHistory(m.channelId, m.id);
      return this.save(m, opts);
    });
  }

  /**
   * The newest 100 messages of a post of a linked forum that has its first one only (archived at its link, or a load
   * that failed), saved inside the queue of the post: what comes after them waits, so the order of the conversation
   * (the order of the ids) is the order of Discord. `before`: the live message saved next, with its own event; only
   * what is older is saved here. Nothing for a post with its history. A failure leaves the post as it was and fails the
   * caller.
   */
  private async fillHistory(channelId: string, before?: string): Promise<void> {
    const post = await this.deps.repo.forumPosts.get(channelId);
    if (post === null || post.historyLoaded) return;
    for (const m of await this.deps.gateway().latestMessages(channelId, 100)) {
      if (before !== undefined && BigInt(m.id) >= BigInt(before)) continue;
      await this.save({ ...m, channelId }, { catchUp: true, history: true });
    }
    await this.deps.repo.forumPosts.setHistoryLoaded(channelId);
  }

  /** The history of a post (see fillHistory) in its queue: when its page is opened, or when it comes back. */
  loadHistory(channelId: string): Promise<void> {
    return this.enqueue(channelId, () => this.fillHistory(channelId));
  }

  /**
   * The posts of the linked forums the start-up catch-up skipped because they were archived, with the last message
   * saved at that moment. Their recovery starts from there, in their own queue, before any live message is saved
   * (saving it moves `last_message_id` on, and what came before it would be lost) or when the reading of the forums
   * sees the post back.
   */
  private readonly skipped = new Map<string, string>();

  /** True when the post had a recovery waiting and it ran. A failure leaves it waiting and fails the caller. */
  private async recoverSkipped(channelId: string): Promise<boolean> {
    const after = this.skipped.get(channelId);
    if (after === undefined) return false;
    await this.recover(channelId, after);
    this.skipped.delete(channelId);
    return true;
  }

  private async save(
    m: DiscordChatMessage,
    opts: { catchUp?: boolean; history?: boolean },
  ): Promise<'saved' | 'own' | 'ignored'> {
    const link = await this.deps.repo.channel(m.channelId);
    if (!link) return 'ignored';
    // The first message of a post is the card of the suggestion (votes, status): the page shows it, the thread does not.
    // The row of the forum has no messages of its own.
    if (isForumRow(link) || (link.kind === 'suggestion' && m.id === m.channelId)) {
      await this.deps.repo.advance(m.channelId, m.id);
      return 'ignored';
    }
    if (m.kind !== 'message') {
      // A join, a pin…: not shown, but not read again at every restart nor counted in the 500.
      await this.deps.repo.advance(m.channelId, m.id);
      return 'ignored';
    }
    const own = m.webhookId !== null && m.webhookId === link.webhookId;
    if (own) {
      // The outbox writes the row from the answer of the webhook, often after this event.
      const kept = await this.deps.repo.refreshOwn(m.id, { attachments: m.attachments, embeds: m.embeds });
      await this.deps.repo.advance(m.channelId, m.id);
      if (kept) {
        this.deps.live.publish(chatEvent('edit', kept));
        return 'own';
      }
      // A message written after the start may still be on its way to the queue: only an older one is a lost one.
      if (!opts.catchUp || SnowflakeUtil.timestampFrom(m.id) >= this.deps.startedAt.getTime()) return 'own';
    }
    const fromWebhook = m.webhookId !== null;
    const row = await this.deps.repo.insertFromDiscord({
      channelId: m.channelId,
      discordMessageId: m.id,
      authorDiscordId: fromWebhook ? null : m.authorId,
      authorIdentityId: fromWebhook ? null : await this.deps.identities.byDiscord(m.authorId),
      authorName: fromWebhook ? m.authorName : null,
      content: m.content,
      replyToId: m.replyToId === null ? null : ((await this.deps.repo.byDiscordId(m.replyToId))?.id ?? null),
      embeds: m.embeds,
      attachments: m.attachments,
      reactions: m.reactions,
      mentionedIdentityIds: await this.mentioned(m),
      createdAt: m.createdAt,
      editedAt: m.editedAt,
      forwarded: m.forwarded,
    });
    await this.deps.repo.advance(m.channelId, m.id);
    if (row === null) return 'ignored';
    // The history of a forum post: what it had before its link reaches no tab one message at a time (a link loads up
    // to 100 per post); the event of the forum after the load reads the lists again. What came after the link does.
    if (!opts.history || row.createdAt > link.linkedAt) this.deps.live.publish(chatEvent('message', row));
    await this.firstMessageChanged(m.channelId, m.id);
    return 'saved';
  }

  updated(m: DiscordChatMessage): Promise<void> {
    return this.enqueue(m.channelId, async () => {
      const row = await this.deps.repo.byDiscordId(m.id);
      if (!row) return;
      const changed = row.viaPortal
        ? // The text of the portal has no reply line: only what Discord adds.
          await this.deps.repo.refreshOwn(m.id, { attachments: m.attachments, embeds: m.embeds })
        : await this.deps.repo.updateFromDiscord(row.id, {
            content: m.content,
            embeds: m.embeds,
            attachments: m.attachments,
            editedAt: m.editedAt,
            mentionedIdentityIds: await this.mentioned(m),
          });
      if (changed) {
        this.deps.live.publish(chatEvent('edit', changed));
        await this.firstMessageChanged(changed.channelId, changed.discordMessageId);
      }
    });
  }

  deleted(channelId: string, discordIds: readonly string[]): Promise<void> {
    return this.enqueue(channelId, async () => {
      const rows = await this.deps.repo.deleteByDiscordIds(channelId, discordIds);
      for (const row of rows) this.deps.live.publish(chatEvent('delete', row));
      if (rows.some((r) => r.discordMessageId === channelId))
        await this.firstMessageChanged(channelId, channelId);
    });
  }

  /**
   * The first message of a post of a linked forum (it has the id of the post) changed: the search text follows it and
   * the list of the forum is read again (its excerpt and its image).
   */
  private async firstMessageChanged(channelId: string, discordMessageId: string | null): Promise<void> {
    if (discordMessageId !== channelId) return;
    const place = this.deps.linked.place(channelId);
    if (place === null || !isForumPost(place)) return;
    await this.deps.repo.forumPosts.refreshSearch(channelId);
    this.deps.live.publish(forumEvent(place.parentId));
  }

  /** `channelId`: the channel of the message, when the event knows it (it keeps the order with the other events). */
  async reacted(change: ReactionChange, channelId?: string): Promise<void> {
    // When it is heard, not when it leaves the hold: the recovery of a channel can read while the catch-up still lists
    // the next places (the question about a closed post), and a reaction of that time may not be in what it read.
    const beforeRead = channelId !== undefined && !this.readSent.has(channelId);
    const channel = channelId ?? (await this.deps.repo.byDiscordId(change.discordMessageId))?.channelId ?? '';
    return this.enqueue(channel, async () => {
      if (beforeRead && this.recovered.has(change.discordMessageId)) return;
      const row = await this.deps.repo.applyReaction(change);
      if (row) this.deps.live.publish(chatEvent('reaction', row));
    });
  }

  /**
   * The recent messages of a channel just linked; the number saved. `history`: the history of a forum post (see save).
   */
  load(
    channelId: string,
    messages: readonly DiscordChatMessage[] | (() => Promise<readonly DiscordChatMessage[]>),
    opts: { history?: boolean } = {},
  ): Promise<number> {
    return this.enqueue(channelId, async () => {
      let saved = 0;
      // A function reads them inside the queue: the caller can put the load in line before anything else.
      for (const m of typeof messages === 'function' ? await messages() : messages)
        if ((await this.save({ ...m, channelId }, { catchUp: true, history: opts.history })) === 'saved')
          saved++;
      return saved;
    });
  }

  /**
   * From the listener of Discord to the catch-up: the live events wait here, so the recovery of every channel
   * starts where the bot stopped and goes first in its queue. The catch-up lets them go once it has listed the
   * channels, also when the listing fails.
   */
  hold(): void {
    if (this.listing !== null) return;
    this.listing = new Promise<void>((resolve) => (this.letGo = resolve));
  }

  /**
   * After a restart: what Discord got while the bot was off, the newest 500 per place (the channels
   * of the chat and of the tickets). The recovery of each place goes first in its queue: its live events wait for its end.
   */
  async catchUp(): Promise<void> {
    this.hold();
    const recoveries: Promise<void>[] = [];
    try {
      // The posts of the linked forums that are archived or have their first message only: nothing to read now (an
      // archived post gets nothing without being opened again, and the reading of the forums sees it come back).
      const idle = await this.deps.repo.forumPosts.idleIds();
      const archived = await this.deps.repo.forumPosts.archivedLoadedIds();
      this.skipped.clear();
      for (const link of await this.deps.repo.allChannels()) {
        if (link.lastMessageId === null) continue;
        // The row of a forum only holds the webhook of its threads: Discord has no messages of a forum to read.
        if (isForumRow(link)) continue;
        if (idle.has(link.channelId)) {
          if (archived.has(link.channelId)) this.skipped.set(link.channelId, link.lastMessageId);
          continue;
        }
        const thread = isThread(link);
        // The post of a closed suggestion (Rejected, Done) is locked: only who manages threads writes there, and the
        // portal keeps its history as it is. The row stays (the page shows it), the read is saved.
        if (link.kind === 'suggestion' && (await this.deps.repo.threadClosed(link.channelId))) continue;
        const after = link.lastMessageId;
        recoveries.push(
          this.enqueue(link.channelId, () => this.recover(link.channelId, after), true).catch(
            async (err: unknown) => {
              // A post deleted while the bot was off sends no event: its row leaves the portal now.
              if (thread && (await this.postIsGone(link.channelId))) return;
              this.deps.logger.warn({ err, channelId: link.channelId }, 'portal chat: catch-up failed');
              // A channel the bot can no longer read: the Admin learns it in #bot-log, not only in the log.
              if (err instanceof MissingPermissionsError) {
                await this.deps.audit
                  .notify(bridgeStrings.catchUpNoAccess(link.channelId))
                  .catch((noteErr: unknown) =>
                    this.deps.logger.warn(
                      { err: noteErr, channelId: link.channelId },
                      'portal chat: could not post the note',
                    ),
                  );
              }
            },
          ),
        );
      }
    } finally {
      this.listing = null;
      this.letGo();
    }
    await Promise.all(recoveries);
  }

  /**
   * What a place got after the last message saved, first in its queue: a post back from archived, whose history the
   * portal already has.
   */
  async catchUpPlace(channelId: string): Promise<void> {
    await this.enqueue(
      channelId,
      async () => {
        if (await this.recoverSkipped(channelId)) return;
        const link = await this.deps.repo.channel(channelId);
        if (link?.lastMessageId == null) return;
        await this.recover(channelId, link.lastMessageId);
      },
      true,
    );
  }

  /** True (and the row dropped, as dropDeleted does for a thread) when Discord no longer has the post. */
  private async postIsGone(threadId: string): Promise<boolean> {
    try {
      if (await this.deps.gateway().getPost(threadId)) return false;
      await this.deps.repo.deleteChannel(threadId);
      this.deps.linked.delete(threadId);
      return true;
    } catch {
      return false;
    }
  }

  private async recover(channelId: string, after: string): Promise<void> {
    this.readSent.add(channelId);
    const { messages, truncated } = await this.deps.gateway().messagesAfter(channelId, after, CATCH_UP_MAX);
    for (const m of messages) {
      if ((await this.save(m, { catchUp: true })) === 'saved') this.recovered.add(m.id);
    }
    if (truncated) await this.deps.audit.notify(bridgeStrings.catchUpTruncated(channelId, CATCH_UP_MAX));
  }

  /** Who a message mentions or answers among the people the bot knows. */
  private async mentioned(m: DiscordChatMessage): Promise<IdentityId[]> {
    // A forward repeats the words of someone else: nobody is mentioned by it.
    if (m.forwarded) return [];
    const ids = new Set<IdentityId>();
    for (const userId of m.mentionedUserIds) {
      const id = await this.deps.identities.byDiscord(userId);
      if (id) ids.add(id);
    }
    if (m.replyToId !== null) {
      const replied = await this.deps.repo.byDiscordId(m.replyToId);
      if (replied?.viaPortal && replied.authorIdentityId) ids.add(replied.authorIdentityId);
    }
    if (m.content.includes('@')) {
      for (const p of mentionedByName(m.content, await this.portalAudience(m.channelId)))
        ids.add(p.identityId);
    }
    return [...ids];
  }

  /** The people of the portal without Discord who see the channel, read again every minute. */
  private async portalAudience(channelId: string): Promise<{ identityId: IdentityId; nickname: string }[]> {
    const now = this.deps.now().getTime();
    const known = this.audience.get(channelId);
    if (known && now - known.at < AUDIENCE_MS) return known.people;
    const [view, people, refs] = await Promise.all([
      this.deps.gateway().permissionView(),
      this.deps.repo.portalPeople(),
      this.deps.allianceRoles(),
    ]);
    const seeing = people.filter((p) =>
      this.deps.access.canView(
        view,
        {
          roleIds: [...expectedRoleIds({ allianceId: p.allianceId, rank: p.rank, status: 'approved' }, refs)],
          discordUserId: null,
          administrator: false,
          identityId: p.identityId,
        },
        channelId,
      ),
    );
    this.audience.set(channelId, { at: now, people: seeing });
    return seeing;
  }
}

/** The catch-up after the start, in the background: the start does not wait for it and a failure is only a warning. */
export function catchUpInBackground(inbox: Pick<BridgeInbox, 'catchUp'>, logger: Logger): void {
  inbox.catchUp().catch((err: unknown) => logger.warn({ err }, 'portal chat: catch-up failed'));
}
