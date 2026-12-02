import { PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { BOT_GUILD_PERMISSIONS } from '../../../src/core/botPermissions.ts';
import type { GuildSnapshot } from '../../../src/core/gateway/types.ts';
import type { ManagedObject } from '../../../src/core/managed.ts';
import { BOT_ALLOW, maskFor, SEND, VIEW } from '../../../src/modules/structure/overwrites.ts';
import { buildPlan, describeOp, type PlanInput } from '../../../src/modules/structure/planner.ts';
import { loadTemplate, parseTemplate } from '../../../src/modules/structure/template.ts';
import type { PlanOp } from '../../../src/modules/structure/types.ts';

const template = loadTemplate('config');
const BOT_PERMISSIONS = BOT_GUILD_PERMISSIONS.reduce((bits, bit) => bits | bit, 0n);

function snapshot(): GuildSnapshot {
  return {
    everyoneRoleId: 'everyone',
    botUserId: 'bot',
    botTopRolePosition: 10,
    botPermissions: BOT_PERMISSIONS,
    community: true,
    roles: new Map([
      ['everyone', { id: 'everyone', name: '@everyone', position: 0, managed: false, permissions: 0n }],
      ['bot-role', { id: 'bot-role', name: 'Test Bot', position: 10, managed: true, permissions: 0n }],
      ['admin', { id: 'admin', name: 'Admin', position: 11, managed: false, permissions: 0n }],
    ]),
    channels: new Map(),
  };
}

function input(over: Partial<PlanInput> = {}): PlanInput {
  return {
    template,
    alliances: [],
    managed: [],
    snapshot: snapshot(),
    alivePanelIds: new Set(),
    ignoredChannelIds: new Set(),
    adminRoleId: 'admin',
    knownPanels: new Set(['welcome', 'donations', 'admin', 'staff', 'tickets', 'suggestions', 'giftcodes']),
    ...over,
  };
}

const count = (ops: PlanOp[], op: PlanOp['op']) => ops.filter((o) => o.op === op).length;

describe('buildPlan on the shipped template', () => {
  it('creates everything on an empty server, roles first and parents before children', () => {
    const { ops, issues } = buildPlan(input());
    expect(issues).toEqual([]);
    expect(count(ops, 'create_role')).toBe(3);
    expect(ops.find((o) => o.op === 'create_role' && o.name === 'Moderator')).toMatchObject({
      permissions: P.KickMembers | P.ModerateMembers | P.ManageMessages | P.ManageThreads,
    });
    expect(count(ops, 'create_category')).toBe(9);
    expect(count(ops, 'create_channel')).toBe(16);
    expect(count(ops, 'set_forum_tags')).toBe(1);
    expect(count(ops, 'post_panel')).toBe(6);
    expect(count(ops, 'set_overwrites')).toBe(0);
    const lastRole = ops.map((o) => o.op).lastIndexOf('create_role');
    const firstCategory = ops.findIndex((o) => o.op === 'create_category');
    expect(lastRole).toBeLessThan(firstCategory);
    ops.forEach((op, i) => {
      if (op.op !== 'create_channel') return;
      const parentIndex = ops.findIndex((o) => o.op === 'create_category' && o.ref.key === op.parent.key);
      expect(parentIndex).toBeLessThan(i);
    });
  });

  it('adds roles, category, channels and staff panel for each alliance', () => {
    const { ops } = buildPlan(input({ alliances: [{ id: 1, tag: 'ELM' }] }));
    const names = (op: PlanOp['op']) =>
      ops.filter((o) => o.op === op && o.ref.allianceId === 1).map((o) => ('name' in o ? o.name : o.op));
    expect(names('create_role')).toEqual(['ELM', 'ELM R4', 'ELM R5']);
    expect(names('create_category')).toEqual(['🛡️ ELM']);
    expect(names('create_channel')).toEqual([
      'elm-announcements',
      'elm-chat',
      'elm-events',
      'elm-war-room',
      'elm-staff',
      'ELM Voice',
    ]);
    expect(ops.some((o) => o.op === 'post_panel' && o.panel === 'staff' && o.ref.allianceId === 1)).toBe(
      true,
    );
  });

  it('blocks when a managed role sits above the bot', () => {
    const snap = snapshot();
    snap.roles.set('g', { id: 'g', name: 'Guest', position: 12, managed: false, permissions: 0n });
    const managed: ManagedObject[] = [
      { kind: 'role', key: 'guest', allianceId: null, discordId: 'g', channelId: null },
    ];
    const { issues } = buildPlan(input({ snapshot: snap, managed }));
    expect(issues).toEqual([{ blocking: true, message: expect.stringContaining('"Guest" is above') }]);
  });

  it('lists unmanaged channels and roles, ignoring temp channels and protected roles', () => {
    const snap = snapshot();
    snap.channels.set('x1', { id: 'x1', name: 'random', type: 'text', parentId: null, overwrites: [] });
    snap.channels.set('x2', { id: 'x2', name: 'tmp', type: 'text', parentId: null, overwrites: [] });
    snap.roles.set('r1', { id: 'r1', name: 'Old', position: 1, managed: false, permissions: 0n });
    snap.roles.set('r2', { id: 'r2', name: 'Server Booster', position: 2, managed: true, permissions: 0n });
    const { unmanaged } = buildPlan(input({ snapshot: snap, ignoredChannelIds: new Set(['x2']) }));
    expect(unmanaged).toEqual({ channels: ['random'], roles: ['Old'] });
  });
});

describe('buildPlan on existing objects', () => {
  const mini = parseTemplate(
    stringify({
      version: 1,
      roles: [],
      allianceRoles: { member: '{TAG}', r4: '{TAG} R4', r5: '{TAG} R5' },
      categories: [
        {
          key: 'info',
          name: 'Info',
          view: ['everyone'],
          channels: [{ key: 'news', name: 'news', panel: 'welcome' }],
        },
      ],
      allianceCategory: {
        key: 'alliance',
        name: '{TAG}',
        view: ['own-members'],
        send: ['own-members'],
        channels: [],
      },
    }),
  );
  const text = maskFor('text');
  const readOnly = (mask: bigint) => [
    { id: 'bot', type: 'member' as const, allow: BOT_ALLOW & mask, deny: 0n },
    { id: 'everyone', type: 'role' as const, allow: VIEW & mask, deny: SEND & mask },
  ];
  const managed: ManagedObject[] = [
    { kind: 'category', key: 'info', allianceId: null, discordId: 'c1', channelId: null },
    { kind: 'channel', key: 'news', allianceId: null, discordId: 'c2', channelId: null },
    { kind: 'channel', key: 'talk', allianceId: null, discordId: 'c3', channelId: null },
    { kind: 'panel', key: 'welcome', allianceId: null, discordId: 'm1', channelId: 'c2' },
  ];
  const existing = () => {
    const snap = snapshot();
    snap.channels.set('c1', {
      id: 'c1',
      name: 'Info',
      type: 'category',
      parentId: null,
      overwrites: readOnly(~0n),
    });
    snap.channels.set('c2', {
      id: 'c2',
      name: 'news',
      type: 'text',
      parentId: 'c1',
      overwrites: readOnly(text),
    });
    snap.channels.set('c3', {
      id: 'c3',
      name: 'Talk',
      type: 'voice',
      parentId: 'c1',
      overwrites: readOnly(maskFor('voice')),
    });
    return snap;
  };
  const miniInput = (over: Partial<PlanInput>) =>
    input({ template: mini, managed, snapshot: existing(), alivePanelIds: new Set(['m1']), ...over });

  it('plans nothing when the server matches', () => {
    expect(buildPlan(miniInput({})).ops).toEqual([]);
  });

  it('fixes drifted permissions on that object only', () => {
    const snap = existing();
    const news = snap.channels.get('c2');
    if (!news) throw new Error('fixture');
    news.overwrites = [{ id: 'everyone', type: 'role', allow: (VIEW | SEND) & text, deny: 0n }];
    const { ops } = buildPlan(miniInput({ snapshot: snap }));
    expect(ops.map((o) => `${o.op}:${o.ref.key}`)).toEqual(['set_overwrites:news']);
  });

  it('recreates a deleted channel and reposts its panel', () => {
    const snap = existing();
    snap.channels.delete('c2');
    const { ops } = buildPlan(miniInput({ snapshot: snap }));
    expect(ops.map((o) => `${o.op}:${o.ref.key}`)).toEqual(['create_channel:news', 'post_panel:welcome']);
  });

  it('reposts a panel whose message was deleted', () => {
    const { ops } = buildPlan(miniInput({ alivePanelIds: new Set() }));
    expect(ops.map((o) => `${o.op}:${o.ref.key}`)).toEqual(['post_panel:welcome']);
  });

  it('warns about panels no enabled module provides', () => {
    const { ops, issues } = buildPlan(miniInput({ knownPanels: new Set() }));
    expect(ops).toEqual([]);
    expect(issues).toEqual([{ blocking: false, message: expect.stringContaining('"welcome"') }]);
  });
});

describe('buildPlan and the server permissions of template roles', () => {
  const rolesTemplate = parseTemplate(
    stringify({
      version: 1,
      roles: [
        { key: 'guest', name: 'Guest' },
        { key: 'helper', name: 'Helper', permissions: ['ManageMessages', 'ManageThreads'] },
      ],
      allianceRoles: { member: '{TAG}', r4: '{TAG} R4', r5: '{TAG} R5' },
      categories: [],
      allianceCategory: { key: 'alliance', name: '{TAG}', view: ['own-members'], channels: [] },
    }),
  );
  const helperBits = P.ManageMessages | P.ManageThreads;
  type RoleOp = Extract<PlanOp, { op: 'create_role' | 'set_role_permissions' }>;
  const roleOps = (ops: PlanOp[]) =>
    ops.filter((o): o is RoleOp => o.op === 'create_role' || o.op === 'set_role_permissions');
  /** Guest and Helper (renamed "Helpers" by hand) already exist, with these permissions. */
  const existingRoles = (guest: bigint, helper: bigint) => {
    const snap = snapshot();
    snap.roles.set('g', { id: 'g', name: 'Guest', position: 1, managed: false, permissions: guest });
    snap.roles.set('h', { id: 'h', name: 'Helpers', position: 2, managed: false, permissions: helper });
    const managed: ManagedObject[] = [
      { kind: 'role', key: 'guest', allianceId: null, discordId: 'g', channelId: null },
      { kind: 'role', key: 'helper', allianceId: null, discordId: 'h', channelId: null },
    ];
    return input({ template: rolesTemplate, snapshot: snap, managed });
  };
  const botWith = (bits: bigint, plan: PlanInput): PlanInput => {
    plan.snapshot.botPermissions = bits;
    return plan;
  };

  it('creates a role with its permissions, and the other roles without any', () => {
    const { ops, issues } = buildPlan(input({ template: rolesTemplate, alliances: [{ id: 1, tag: 'ELM' }] }));
    expect(issues).toEqual([]);
    expect(roleOps(ops).map((o) => [o.op, o.name, o.permissions])).toEqual([
      ['create_role', 'Guest', 0n],
      ['create_role', 'Helper', helperBits],
      ['create_role', 'ELM', 0n],
      ['create_role', 'ELM R4', 0n],
      ['create_role', 'ELM R5', 0n],
    ]);
  });

  it('puts back the permissions of a role changed by hand, and leaves the other roles alone', () => {
    const { ops, issues } = buildPlan(existingRoles(P.SendMessages, P.ManageMessages | P.KickMembers));
    expect(issues).toEqual([]);
    expect(roleOps(ops)).toEqual([
      {
        op: 'set_role_permissions',
        ref: { kind: 'role', key: 'helper', allianceId: null },
        name: 'Helpers',
        permissions: helperBits,
      },
    ]);
    expect(ops.map(describeOp)).toEqual(['fix the server permissions of role "Helpers"']);
    expect(buildPlan(existingRoles(P.SendMessages, helperBits)).ops).toEqual([]);
  });

  it('blocks, and leaves the role alone, when it has permissions the bot cannot remove', () => {
    const { ops, issues } = buildPlan(existingRoles(0n, helperBits | P.BanMembers));
    expect(issues).toEqual([
      {
        blocking: true,
        message:
          'Role "Helpers" has permissions the bot cannot remove: BanMembers. Remove them by hand in Server Settings → Roles.',
      },
    ]);
    expect(roleOps(ops)).toEqual([]);
  });

  it('reports in one plan the permissions to remove by hand and those the bot cannot give', () => {
    const { ops, issues } = buildPlan(botWith(P.ManageMessages, existingRoles(0n, P.BanMembers)));
    expect(issues).toEqual([
      {
        blocking: true,
        message:
          'Role "Helpers" has permissions the bot cannot remove: BanMembers. Remove them by hand in Server Settings → Roles.',
      },
      {
        blocking: true,
        message:
          'The bot cannot give role "Helpers" permissions it does not have: ManageThreads. Add them to the bot\'s role in Server Settings → Roles.',
      },
    ]);
    expect(roleOps(ops)).toEqual([]);
  });

  it('blocks when the bot lacks a permission it has to give, and only then', () => {
    const message = (role: string) =>
      `The bot cannot give role "${role}" permissions it does not have: ManageThreads. Add them to the bot's role in Server Settings → Roles.`;
    expect(buildPlan(botWith(P.ManageMessages, input({ template: rolesTemplate }))).issues).toEqual([
      { blocking: true, message: message('Helper') },
    ]);
    expect(buildPlan(botWith(P.ManageMessages, existingRoles(0n, 0n))).issues).toEqual([
      { blocking: true, message: message('Helpers') },
    ]);
    expect(buildPlan(botWith(P.ManageMessages, existingRoles(0n, helperBits))).issues).toEqual([]);
  });
});

describe('buildPlan with a forum channel', () => {
  const forumTemplate = parseTemplate(
    stringify({
      version: 1,
      roles: [],
      allianceRoles: { member: '{TAG}', r4: '{TAG} R4', r5: '{TAG} R5' },
      categories: [
        {
          key: 'talk',
          name: 'Talk',
          view: ['members'],
          send: ['members'],
          channels: [
            {
              key: 'ideas',
              name: 'ideas',
              type: 'forum',
              send: [],
              reply: ['members'],
              panel: 'ideas',
              tags: ['Open', 'Done'],
              allianceTags: true,
            },
          ],
        },
      ],
      allianceCategory: { key: 'alliance', name: '{TAG}', view: ['own-members'], channels: [] },
    }),
  );
  const ideas = { kind: 'channel' as const, key: 'ideas', allianceId: null };
  const forumInput = (over: Partial<PlanInput> = {}) =>
    input({
      template: forumTemplate,
      alliances: [{ id: 1, tag: 'ELM' }],
      knownPanels: new Set(['ideas']),
      ...over,
    });
  const tagOps = (ops: PlanOp[]) => ops.filter((o) => o.op === 'set_forum_tags');

  it('creates the forum, then its tags, then the panel as a pinned post', () => {
    const { ops, issues } = buildPlan(forumInput());
    expect(issues).toEqual([]);
    expect(ops.filter((o) => o.ref.key === 'ideas')).toEqual([
      expect.objectContaining({ op: 'create_channel', ref: ideas, type: 'forum', name: 'ideas' }),
      {
        op: 'set_forum_tags',
        ref: ideas,
        name: 'ideas',
        tags: [
          { name: 'Open', moderated: true },
          { name: 'Done', moderated: true },
          { name: 'ELM', moderated: true },
        ],
      },
      {
        op: 'post_panel',
        ref: { kind: 'panel', key: 'ideas', allianceId: null },
        panel: 'ideas',
        channel: ideas,
        inForum: true,
      },
    ]);
    expect(ops.filter((o) => o.ref.key === 'ideas').map(describeOp)).toEqual([
      'create forum channel "ideas"',
      'update the tags of forum "ideas"',
      'post the ideas panel as a pinned post',
    ]);
  });

  it('leaves the forum out, and says why, on a server without Community', () => {
    const snap = snapshot();
    snap.community = false;
    const { ops, issues } = buildPlan(forumInput({ snapshot: snap }));
    expect(issues).toEqual([
      { blocking: false, message: 'Enable Community in Server Settings to create #ideas.' },
    ]);
    expect(ops.some((o) => o.ref.key === 'ideas')).toBe(false);
    expect(ops.map((o) => o.op)).toContain('create_category');
  });

  it('adds only the missing tags, keeping the others with their ids and making the wanted ones moderated', () => {
    const snap = snapshot();
    snap.channels.set('c1', { id: 'c1', name: 'Talk', type: 'category', parentId: null, overwrites: [] });
    snap.channels.set('f1', {
      id: 'f1',
      name: 'ideas',
      type: 'forum',
      parentId: 'c1',
      overwrites: [],
      tags: [
        { id: 't1', name: 'Open', moderated: true },
        { id: 't2', name: 'Done', moderated: false },
        { id: 't3', name: 'Old', moderated: false },
      ],
    });
    const managed: ManagedObject[] = [
      { kind: 'category', key: 'talk', allianceId: null, discordId: 'c1', channelId: null },
      { kind: 'channel', key: 'ideas', allianceId: null, discordId: 'f1', channelId: null },
    ];
    const alliances = [
      { id: 1, tag: 'ELM' },
      { id: 2, tag: 'ABC' },
    ];
    expect(tagOps(buildPlan(forumInput({ snapshot: snap, managed, alliances })).ops)).toEqual([
      {
        op: 'set_forum_tags',
        ref: ideas,
        name: 'ideas',
        tags: [
          { id: 't1', name: 'Open', moderated: true },
          { id: 't2', name: 'Done', moderated: true },
          { id: 't3', name: 'Old', moderated: false },
          { name: 'ELM', moderated: true },
          { name: 'ABC', moderated: true },
        ],
      },
    ]);
    const forumChannel = snap.channels.get('f1');
    if (!forumChannel) throw new Error('fixture');
    forumChannel.tags = [
      { id: 't1', name: 'Open', moderated: true },
      { id: 't2', name: 'Done', moderated: true },
      { id: 't4', name: 'ELM', moderated: true },
    ];
    expect(tagOps(buildPlan(forumInput({ snapshot: snap, managed })).ops)).toEqual([]);
  });

  it('leaves the alliances beyond 20 tags without one, and says so without blocking', () => {
    const alliances = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, tag: `A${i + 1}` }));
    const { ops, issues } = buildPlan(forumInput({ alliances }));
    const [tags] = tagOps(ops);
    expect(tags?.op === 'set_forum_tags' && tags.tags.map((t) => t.name)).toEqual([
      'Open',
      'Done',
      ...alliances.slice(0, 18).map((a) => a.tag),
    ]);
    expect(issues).toEqual([
      { blocking: false, message: '#ideas has room for 20 tags: no tag for A19, A20.' },
    ]);
  });
});
