import { ChannelType, Client, ClientUser, Status, type ClientOptions, type Guild } from 'discord.js';

/** A payload of the Discord API, as the gateway sends it. */
export type RawPayload = Record<string, unknown>;

/**
 * The parts of discord.js driven by hand here, which its typings do not show: the managers' `_add` (what the gateway
 * handlers call) and the packet entry of the WebSocket manager. discord.js is pinned in package.json; an update that
 * moves them breaks these tests first.
 */
interface Internals {
  guilds: { _add(data: RawPayload): Guild };
  users: { _add(data: RawPayload): unknown };
  ws: {
    status: Status;
    handlePacket(packet: { t: string; d: RawPayload; op: number }, shard: { id: number }): boolean;
  };
}

let next = 100_000_000_000_000_000n;
/** A new snowflake, larger than the one before. */
export const snowflake = (): string => String(next++);

/** A user of Discord, as the API sends it. */
export const rawUser = (id: string, name: string): RawPayload => ({
  id,
  username: name.toLowerCase(),
  global_name: name,
  avatar: null,
  discriminator: '0',
  bot: false,
});

export interface OfflineDiscord {
  client: Client;
  guild: Guild;
  /** A text channel of the server. */
  channelId: string;
  /** A forum of the server. */
  forumId: string;
  /** A user who is a member of the server. */
  member: RawPayload & { id: string };
  /** Makes a user a member of the server. */
  addMember(user: RawPayload): void;
  /** Puts a user in the cache of users without making them a member. */
  addUser(user: RawPayload): void;
  /** Hands an event of the gateway to discord.js, as if Discord had sent it. */
  packet(type: string, data: RawPayload): void;
  /** Stops the sweepers of the client. */
  close(): Promise<void>;
}

/**
 * A discord.js client with no login and no network: one server with a text channel, a forum and a member, and the bot
 * itself. Events go in through `packet`, so they take the path of the real gateway: the handlers, the caches and the
 * partials of discord.js.
 */
export function offlineDiscord(options: ClientOptions): OfflineDiscord {
  const client = new Client(options);
  const internals = client as unknown as Internals;
  const guildId = snowflake();
  const channelId = snowflake();
  const forumId = snowflake();
  // What the READY event builds: the bot as the client user, and in the cache of users.
  const bot = { ...rawUser(snowflake(), 'Bot'), bot: true };
  client.user = new (ClientUser as unknown as new (client: Client, data: RawPayload) => ClientUser)(
    client,
    bot,
  );
  internals.users._add(bot);
  const guild = internals.guilds._add({
    id: guildId,
    name: 'Server',
    owner_id: snowflake(),
    features: [],
    emojis: [],
    stickers: [],
    member_count: 1,
    unavailable: false,
    roles: [
      {
        id: guildId,
        name: '@everyone',
        permissions: '0',
        position: 0,
        color: 0,
        hoist: false,
        managed: false,
        mentionable: false,
        flags: 0,
      },
    ],
    channels: [
      {
        id: channelId,
        type: ChannelType.GuildText,
        name: 'chat',
        position: 0,
        permission_overwrites: [],
        parent_id: null,
      },
      {
        id: forumId,
        type: ChannelType.GuildForum,
        name: 'forum',
        position: 1,
        permission_overwrites: [],
        parent_id: null,
        available_tags: [],
        flags: 0,
      },
    ],
    threads: [],
    members: [],
    presences: [],
    voice_states: [],
  });
  const addMember = (user: RawPayload): void => {
    (guild.members as unknown as { _add(data: RawPayload): unknown })._add({
      user,
      roles: [],
      joined_at: new Date().toISOString(),
      deaf: false,
      mute: false,
      flags: 0,
    });
  };
  const member = rawUser(snowflake(), 'Vik') as RawPayload & { id: string };
  addMember(member);
  // Packets wait in a queue until the gateway is ready.
  internals.ws.status = Status.Ready;
  return {
    client,
    guild,
    channelId,
    forumId,
    member,
    addMember,
    addUser: (user) => void internals.users._add(user),
    packet: (type, data) => void internals.ws.handlePacket({ t: type, d: data, op: 0 }, { id: 0 }),
    close: () => client.destroy(),
  };
}

/** A message of a member in a channel, as MESSAGE_CREATE sends it. */
export function rawMessage(
  d: OfflineDiscord,
  channelId: string,
  content = 'hello',
): RawPayload & { id: string } {
  return {
    id: snowflake(),
    channel_id: channelId,
    guild_id: d.guild.id,
    author: d.member,
    content,
    timestamp: new Date().toISOString(),
    edited_timestamp: null,
    tts: false,
    mention_everyone: false,
    mentions: [],
    mention_roles: [],
    attachments: [],
    embeds: [],
    pinned: false,
    type: 0,
  };
}

/** The messages discord.js keeps for a channel. */
export function messagesKept(d: OfflineDiscord, channelId: string): number {
  const channel = d.client.channels.cache.get(channelId);
  if (!channel?.isTextBased()) throw new Error(`no text channel ${channelId}`);
  return channel.messages.cache.size;
}
