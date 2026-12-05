import { PermissionFlagsBits as P, PermissionsBitField } from 'discord.js';
import type { ResolvedOverwrite } from './gateway/types.ts';

export const ALL_PERMISSIONS: bigint = PermissionsBitField.All;

/** What the algorithm needs of a server: the @everyone role and the server-level permissions of each role. */
export interface PermissionGuild {
  everyoneRoleId: string;
  roles: ReadonlyMap<string, { permissions: bigint }>;
}

export interface PermissionChannel {
  overwrites: readonly ResolvedOverwrite[];
  /** A thread: Discord gives it the permissions of its parent channel. */
  parent?: PermissionChannel;
}

/** @everyone OR every role of the set; a role the server does not have counts for nothing. */
export function basePermissions(guild: PermissionGuild, roleIds: Iterable<string>): bigint {
  let bits = guild.roles.get(guild.everyoneRoleId)?.permissions ?? 0n;
  for (const id of roleIds) bits |= guild.roles.get(id)?.permissions ?? 0n;
  return bits;
}

/**
 * The permissions of a set of roles in a channel, with the algorithm Discord documents: the base
 * of @everyone and the roles (Administrator: everything); the overwrite of @everyone (deny, then allow); the overwrites
 * of the roles of the set that the server has, summed (every deny, then every allow); the overwrite of the member. A thread has the
 * permissions of its parent (the portal reads SendMessagesInThreads there: portalAbilities). The server owner gets
 * everything from the caller, as MemberInfo.administrator. Equal to discord.js permissionsFor (the test).
 */
export function computePermissions(
  guild: PermissionGuild,
  channel: PermissionChannel,
  roleIds: readonly string[],
  memberId?: string,
): bigint {
  if (channel.parent) return computePermissions(guild, channel.parent, roleIds, memberId);
  const held = new Set(roleIds.filter((id) => id !== guild.everyoneRoleId && guild.roles.has(id)));
  let bits = basePermissions(guild, held);
  if ((bits & P.Administrator) !== 0n) return ALL_PERMISSIONS;
  const everyone = channel.overwrites.find((o) => o.type === 'role' && o.id === guild.everyoneRoleId);
  if (everyone) bits = (bits & ~everyone.deny) | everyone.allow;
  let deny = 0n;
  let allow = 0n;
  for (const o of channel.overwrites) {
    if (o.type !== 'role' || o.id === guild.everyoneRoleId || !held.has(o.id)) continue;
    deny |= o.deny;
    allow |= o.allow;
  }
  bits = (bits & ~deny) | allow;
  if (memberId !== undefined) {
    const own = channel.overwrites.find((o) => o.type === 'member' && o.id === memberId);
    if (own) bits = (bits & ~own.deny) | own.allow;
  }
  return bits;
}

/** The same shape as ChannelAbilities of src/modules/portal/api/types.ts (web reads that one). */
export interface ChannelAbilities {
  view: boolean;
  write: boolean;
  attach: boolean;
  mentionEveryone: boolean;
  manageMessages: boolean;
}

const has = (bits: bigint, flag: bigint) => (bits & flag) === flag;

/** What the portal lets a person do: each ability needs the one it builds on, as Discord does. */
export function portalAbilities(bits: bigint, thread = false): ChannelAbilities {
  const view = has(bits, P.ViewChannel) && has(bits, P.ReadMessageHistory);
  const write = view && has(bits, thread ? P.SendMessagesInThreads : P.SendMessages);
  return {
    view,
    write,
    attach: write && has(bits, P.AttachFiles),
    mentionEveryone: write && has(bits, P.MentionEveryone),
    manageMessages: view && has(bits, P.ManageMessages),
  };
}

/** What a person may do in a forum or a media channel as a whole (the posts read through portalAbilities(bits, true)). */
export interface ForumAbilities {
  /** A new post: Send Messages in the forum, as on Discord. */
  createPost: boolean;
  /** Images on the first message of a new post. */
  attach: boolean;
  /** Pin, lock, close, edit and delete any post: Manage Threads. */
  moderate: boolean;
  /** The slow mode of the forum and of its posts does not count (Manage Messages or Manage Channels, as on Discord). */
  slowmodeExempt: boolean;
}

export function forumAbilities(bits: bigint): ForumAbilities {
  const view = has(bits, P.ViewChannel) && has(bits, P.ReadMessageHistory);
  const createPost = view && has(bits, P.SendMessages);
  return {
    createPost,
    attach: createPost && has(bits, P.AttachFiles),
    moderate: view && has(bits, P.ManageThreads),
    slowmodeExempt: has(bits, P.ManageMessages) || has(bits, P.ManageChannels),
  };
}
