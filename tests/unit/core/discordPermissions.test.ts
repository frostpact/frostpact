import {
  ChannelType,
  Client,
  PermissionFlagsBits as P,
  PermissionsBitField,
  type Guild,
  type GuildMember,
} from 'discord.js';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ALL_PERMISSIONS,
  computePermissions,
  portalAbilities,
  type PermissionChannel,
  type PermissionGuild,
} from '../../../src/core/discordPermissions.ts';
import type { ResolvedOverwrite } from '../../../src/core/gateway/types.ts';

const OWNER = '400000000000000009';
const MEMBER = '400000000000000001';
const R = ['200000000000000001', '200000000000000002', '200000000000000003', '200000000000000004'] as const;

interface Case {
  everyone: bigint;
  roles: Record<string, bigint>;
  /** `everyone` stands for the @everyone role of the case. */
  overwrites: ResolvedOverwrite[];
  memberRoles: string[];
  memberId: string;
}

const client = new Client({ intents: [] });
afterAll(() => client.destroy());
let seq = 0;

/** The case in discord.js (its own server, channel and thread ids) and in our types; both answer for the channel and the thread. */
function build(c: Case) {
  const pad = String(++seq).padStart(6, '0');
  const ids = { guild: `1000000000${pad}`, channel: `3000000000${pad}`, thread: `5000000000${pad}` };
  const idOf = (id: string) => (id === 'everyone' ? ids.guild : id);
  const role = (id: string, permissions: bigint, position: number) => ({
    id,
    name: id,
    permissions: String(permissions),
    position,
    color: 0,
    hoist: false,
    managed: false,
    mentionable: false,
    flags: 0,
  });
  const guild = (client.guilds as unknown as { _add(data: unknown): Guild })._add({
    id: ids.guild,
    name: 'test',
    owner_id: OWNER,
    features: [],
    emojis: [],
    stickers: [],
    members: [],
    roles: [
      role(ids.guild, c.everyone, 0),
      ...Object.entries(c.roles).map(([id, p], i) => role(id, p, i + 1)),
    ],
    channels: [
      {
        id: ids.channel,
        type: ChannelType.GuildText,
        name: 'chat',
        position: 0,
        permission_overwrites: c.overwrites.map((o) => ({
          id: idOf(o.id),
          type: o.type === 'role' ? 0 : 1,
          allow: String(o.allow),
          deny: String(o.deny),
        })),
      },
    ],
    threads: [
      {
        id: ids.thread,
        type: ChannelType.PublicThread,
        name: 'thread',
        parent_id: ids.channel,
        guild_id: ids.guild,
        thread_metadata: {
          archived: false,
          locked: false,
          auto_archive_duration: 60,
          archive_timestamp: '2026-11-27T00:00:00.000Z',
        },
      },
    ],
  });
  const known = new Set(Object.keys(c.roles));
  const member: GuildMember = (guild.members as unknown as { _add(data: unknown): GuildMember })._add({
    user: { id: c.memberId, username: 'm', discriminator: '0' },
    roles: c.memberRoles.filter((r) => known.has(r)),
    joined_at: '2026-01-01T00:00:00.000Z',
    deaf: false,
    mute: false,
  });
  const ours: PermissionGuild = {
    everyoneRoleId: ids.guild,
    roles: new Map([
      [ids.guild, { permissions: c.everyone }],
      ...Object.entries(c.roles).map(([id, p]) => [id, { permissions: p }] as const),
    ]),
  };
  const channel: PermissionChannel = { overwrites: c.overwrites.map((o) => ({ ...o, id: idOf(o.id) })) };
  // The owner and Administrator get everything, as MemberInfo.administrator says.
  const mine = (ch: PermissionChannel) =>
    c.memberId === OWNER ? ALL_PERMISSIONS : computePermissions(ours, ch, c.memberRoles, c.memberId);
  return {
    discord: guild.channels.cache.get(ids.channel)!.permissionsFor(member).bitfield,
    discordThread: guild.channels.cache.get(ids.thread)!.permissionsFor(member).bitfield,
    ours: mine(channel),
    oursThread: mine({ overwrites: [], parent: channel }),
  };
}

const ow = (id: string, type: 'role' | 'member', allow = 0n, deny = 0n): ResolvedOverwrite => ({
  id,
  type,
  allow,
  deny,
});

describe('computePermissions against discord.js permissionsFor', () => {
  it.each<[string, Case]>([
    [
      '@everyone only',
      {
        everyone: P.ViewChannel | P.SendMessages,
        roles: {},
        overwrites: [],
        memberRoles: [],
        memberId: MEMBER,
      },
    ],
    [
      '@everyone denied, a role allowed',
      {
        everyone: P.ViewChannel,
        roles: { [R[0]]: 0n },
        overwrites: [
          ow('everyone', 'role', 0n, P.ViewChannel),
          ow(R[0], 'role', P.ViewChannel | P.SendMessages),
        ],
        memberRoles: [R[0]],
        memberId: MEMBER,
      },
    ],
    [
      'the allows of the roles win over their denies',
      {
        everyone: P.ViewChannel,
        roles: { [R[0]]: 0n, [R[1]]: 0n },
        overwrites: [ow(R[0], 'role', 0n, P.SendMessages), ow(R[1], 'role', P.SendMessages)],
        memberRoles: [R[0], R[1]],
        memberId: MEMBER,
      },
    ],
    [
      'the member overwrite beats the roles',
      {
        everyone: P.ViewChannel,
        roles: { [R[0]]: P.SendMessages },
        overwrites: [
          ow(R[0], 'role', P.AttachFiles),
          ow(MEMBER, 'member', 0n, P.SendMessages | P.ViewChannel),
        ],
        memberRoles: [R[0]],
        memberId: MEMBER,
      },
    ],
    [
      'the overwrite of another member does nothing',
      {
        everyone: P.ViewChannel,
        roles: {},
        overwrites: [ow('400000000000000077', 'member', 0n, P.ViewChannel)],
        memberRoles: [],
        memberId: MEMBER,
      },
    ],
    [
      'Administrator on a role is everything',
      {
        everyone: 0n,
        roles: { [R[0]]: P.Administrator },
        overwrites: [ow('everyone', 'role', 0n, P.ViewChannel)],
        memberRoles: [R[0]],
        memberId: MEMBER,
      },
    ],
    [
      'discord.js gives the owner every permission, which the caller maps to administrator',
      {
        everyone: 0n,
        roles: {},
        overwrites: [ow('everyone', 'role', 0n, P.ViewChannel)],
        memberRoles: [],
        memberId: OWNER,
      },
    ],
    [
      'an overwrite on a role the server does not have counts for nothing',
      {
        everyone: P.ViewChannel,
        roles: {},
        overwrites: [ow('299999999999999999', 'role', P.ViewChannel | P.SendMessages)],
        memberRoles: ['299999999999999999'],
        memberId: MEMBER,
      },
    ],
    [
      'a role the server no longer has counts for nothing',
      {
        everyone: P.ViewChannel,
        roles: {},
        overwrites: [],
        memberRoles: ['299999999999999999'],
        memberId: MEMBER,
      },
    ],
  ])('%s', (_name, c) => {
    const r = build(c);
    expect(r.ours).toBe(r.discord);
    expect(r.oursThread).toBe(r.discordThread);
  });

  it('agrees on 2000 random servers', () => {
    // mulberry32: the same cases on every run.
    let seed = 20261127;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const FLAGS = [
      P.ViewChannel,
      P.SendMessages,
      P.ReadMessageHistory,
      P.AttachFiles,
      P.MentionEveryone,
      P.ManageMessages,
      P.SendMessagesInThreads,
      P.ManageWebhooks,
    ];
    const bits = () => FLAGS.reduce((b, f) => (rnd() < 0.4 ? b | f : b), 0n);
    for (let n = 0; n < 2000; n++) {
      const memberId = MEMBER;
      const overwrites: ResolvedOverwrite[] = [];
      if (rnd() < 0.7) overwrites.push(ow('everyone', 'role', bits(), bits()));
      for (const r of R) if (rnd() < 0.5) overwrites.push(ow(r, 'role', bits(), bits()));
      if (rnd() < 0.3) overwrites.push(ow('299999999999999999', 'role', bits(), bits()));
      if (rnd() < 0.5) overwrites.push(ow(memberId, 'member', bits(), bits()));
      if (rnd() < 0.3) overwrites.push(ow('400000000000000077', 'member', bits(), bits()));
      const c: Case = {
        everyone: bits(),
        roles: Object.fromEntries(R.map((r) => [r, rnd() < 0.03 ? P.Administrator : bits()])),
        overwrites,
        memberRoles: [...R.filter(() => rnd() < 0.5), ...(rnd() < 0.2 ? ['299999999999999999'] : [])],
        memberId,
      };
      const r = build(c);
      expect([r.ours, r.oursThread], `case ${n}`).toEqual([r.discord, r.discordThread]);
    }
  });
});

describe('portalAbilities', () => {
  it('reads the abilities of the portal, each needing the one before', () => {
    expect(portalAbilities(P.ViewChannel)).toEqual({
      view: false,
      write: false,
      attach: false,
      mentionEveryone: false,
      manageMessages: false,
    });
    const reader = P.ViewChannel | P.ReadMessageHistory;
    expect(portalAbilities(reader | P.AttachFiles).write).toBe(false);
    expect(portalAbilities(reader | P.SendMessages | P.AttachFiles | P.MentionEveryone)).toEqual({
      view: true,
      write: true,
      attach: true,
      mentionEveryone: true,
      manageMessages: false,
    });
    expect(portalAbilities(reader | P.SendMessages, true).write).toBe(false);
    expect(portalAbilities(reader | P.SendMessagesInThreads, true).write).toBe(true);
    expect(portalAbilities(PermissionsBitField.All)).toEqual({
      view: true,
      write: true,
      attach: true,
      mentionEveryone: true,
      manageMessages: true,
    });
  });
  it('needs ViewChannel and ReadMessageHistory for everything', () => {
    const none = { view: false, write: false, attach: false, mentionEveryone: false, manageMessages: false };
    expect(portalAbilities(PermissionsBitField.All & ~P.ViewChannel)).toEqual(none);
    expect(portalAbilities(P.AttachFiles | P.MentionEveryone)).toEqual(none);
  });
  it('lets a reader manage messages without writing', () => {
    const a = portalAbilities(P.ViewChannel | P.ReadMessageHistory | P.ManageMessages);
    expect(a.manageMessages).toBe(true);
    expect(a.write).toBe(false);
  });
  it('gives no attach or mention without SendMessages', () => {
    const a = portalAbilities(P.ViewChannel | P.ReadMessageHistory | P.AttachFiles | P.MentionEveryone);
    expect(a.attach).toBe(false);
    expect(a.mentionEveryone).toBe(false);
  });
});
