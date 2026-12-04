import { Events, type Client, type MessageReaction, type PartialMessageReaction } from 'discord.js';
import { toChatMessage, toPostInfo } from '../../core/gateway/discord.ts';
import type { Logger } from '../../core/logger.ts';
import type { ForumSync } from './forumSync.ts';
import type { BridgeInbox } from './inbox.ts';
import { isForumPost } from './kinds.ts';
import type { LinkedChannels } from './linked.ts';
import type { ChannelLinks } from './links.ts';

export interface ChatListenerDeps {
  guildId: string;
  linked: Pick<LinkedChannels, 'has' | 'place'>;
  inbox: Pick<BridgeInbox, 'created' | 'updated' | 'deleted' | 'reacted'>;
  links: Pick<ChannelLinks, 'dropDeleted'>;
  forums: Pick<ForumSync, 'created' | 'updated' | 'settingsChanged'>;
  logger: Logger;
}

const emojiOf = (e: { id: string | null; name: string | null; animated?: boolean | null }) => ({
  id: e.id,
  name: e.name ?? '',
  animated: e.animated ?? false,
});

/**
 * The events of Discord for the chat of the portal: the messages of the linked places and the posts of the linked
 * forums. With GuildMessages the bot hears every channel: only the linked ones go further, from a set in memory. A
 * failure is a warning: the gateway goes on.
 */
export function listenForChat(client: Client, deps: ChatListenerDeps): void {
  const linked = (guildId: string | null | undefined, channelId: string | null | undefined) =>
    guildId === deps.guildId && typeof channelId === 'string' && deps.linked.has(channelId);
  const run = (what: string, work: () => Promise<unknown>) => {
    // `Promise.resolve().then` also catches an error thrown at once by the work.
    Promise.resolve()
      .then(work)
      .catch((err: unknown) => deps.logger.warn({ err, what }, 'portal chat: a Discord event failed'));
  };
  /** A forum an Admin linked (not #suggestions, whose posts are linked when their page is opened). */
  const linkedForum = (id: string | null) => {
    if (id === null) return false;
    const place = deps.linked.place(id);
    return place?.kind === 'forum' && place.parentId === null;
  };
  client.on(Events.ThreadCreate, (t, newlyCreated) => {
    // discord.js says ThreadCreate also when the bot is added to a thread (joinThread): only a new post counts.
    if (newlyCreated && t.guildId === deps.guildId && linkedForum(t.parentId))
      run('thread create', () => deps.forums.created(toPostInfo(t)));
  });
  client.on(Events.ThreadUpdate, (_old, t) => {
    if (t.guildId !== deps.guildId) return;
    const place = deps.linked.place(t.id);
    // A post of the portal, or a post of a linked forum whose link failed: it joins now.
    if ((place !== null && isForumPost(place)) || (place === null && linkedForum(t.parentId)))
      run('thread update', () => deps.forums.updated(toPostInfo(t)));
  });
  client.on(Events.ChannelUpdate, (_old, c) => {
    if ('guildId' in c && c.guildId === deps.guildId && linkedForum(c.id)) deps.forums.settingsChanged(c.id);
  });
  client.on(Events.ChannelDelete, (c) => {
    if (linked('guildId' in c ? c.guildId : null, c.id))
      run('channel delete', () => deps.links.dropDeleted(c.id));
  });
  client.on(Events.ThreadDelete, (t) => {
    if (linked(t.guildId, t.id)) run('thread delete', () => deps.links.dropDeleted(t.id));
  });
  client.on(Events.MessageCreate, (m) => {
    if (linked(m.guildId, m.channelId)) run('create', () => deps.inbox.created(toChatMessage(m)));
  });
  client.on(Events.MessageUpdate, (_old, m) => {
    if (linked(m.guildId, m.channelId)) {
      run('update', async () => deps.inbox.updated(toChatMessage(m.partial ? await m.fetch() : m)));
    }
  });
  client.on(Events.MessageDelete, (m) => {
    if (linked(m.guildId, m.channelId)) run('delete', () => deps.inbox.deleted(m.channelId, [m.id]));
  });
  client.on(Events.MessageBulkDelete, (messages, channel) => {
    if (linked(channel.guildId, channel.id)) {
      run('bulk delete', () => deps.inbox.deleted(channel.id, [...messages.keys()]));
    }
  });
  const reaction = (kind: 'add' | 'remove') => (r: MessageReaction | PartialMessageReaction) => {
    if (!linked(r.message.guildId, r.message.channelId)) return;
    run(`reaction ${kind}`, () =>
      deps.inbox.reacted(
        { kind, discordMessageId: r.message.id, emoji: emojiOf(r.emoji), count: r.partial ? null : r.count },
        r.message.channelId,
      ),
    );
  };
  client.on(Events.MessageReactionAdd, reaction('add'));
  client.on(Events.MessageReactionRemove, reaction('remove'));
  client.on(Events.MessageReactionRemoveAll, (m) => {
    if (linked(m.guildId, m.channelId)) {
      run('reactions cleared', () =>
        deps.inbox.reacted({ kind: 'clear', discordMessageId: m.id }, m.channelId),
      );
    }
  });
  client.on(Events.MessageReactionRemoveEmoji, (r) => {
    if (linked(r.message.guildId, r.message.channelId)) {
      run('emoji cleared', () =>
        deps.inbox.reacted(
          { kind: 'clearEmoji', discordMessageId: r.message.id, emoji: emojiOf(r.emoji) },
          r.message.channelId,
        ),
      );
    }
  });
}
