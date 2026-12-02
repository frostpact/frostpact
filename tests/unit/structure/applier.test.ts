import { PermissionFlagsBits as P } from 'discord.js';
import { DrizzleQueryError } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import type { SnapshotChannel } from '../../../src/core/gateway/types.ts';
import type { PanelRegistry } from '../../../src/core/panels.ts';
import { applyPlan } from '../../../src/modules/structure/applier.ts';
import { VIEW } from '../../../src/modules/structure/overwrites.ts';
import { buildPlan } from '../../../src/modules/structure/planner.ts';
import { loadTemplate, parseTemplate, type Template } from '../../../src/modules/structure/template.ts';
import type { AllianceRef } from '../../../src/modules/structure/types.ts';
import { FakeGateway } from '../../fakes/fakeGateway.ts';
import { FakeManagedStore } from '../../fakes/fakeManagedStore.ts';
import { testPanels } from '../../fakes/testPanels.ts';

const template = loadTemplate('config');
const ELM: AllianceRef = { id: 1, tag: 'ELM' };

async function planFor(
  gw: FakeGateway,
  store: FakeManagedStore,
  alliances: AllianceRef[],
  panels: PanelRegistry,
  t: Template = template,
) {
  const managed = await store.list();
  const alive = new Set<string>();
  for (const m of managed) {
    if (m.kind === 'panel' && m.channelId && (await gw.messageExists(m.channelId, m.discordId)))
      alive.add(m.discordId);
  }
  return buildPlan({
    template: t,
    alliances,
    managed,
    snapshot: await gw.snapshot(),
    alivePanelIds: alive,
    ignoredChannelIds: new Set(),
    adminRoleId: 'admin',
    knownPanels: panels.kinds(),
  });
}

async function applyAll(
  gw: FakeGateway,
  store: FakeManagedStore,
  alliances: AllianceRef[],
  panels: PanelRegistry,
  t: Template = template,
) {
  const plan = await planFor(gw, store, alliances, panels, t);
  return applyPlan(plan, { gateway: gw, managed: store, panels, identity: await gw.identity() });
}

describe('applyPlan', () => {
  it('reports a failed save without the parameters of the query', async () => {
    const gw = new FakeGateway();
    const store = new FakeManagedStore();
    store.upsert = async () => {
      throw new DrizzleQueryError(
        'insert into "managed_objects" ("discord_id") values ($1)',
        ['secret-77'],
        new Error('connection reset'),
      );
    };
    const report = await applyAll(gw, store, [ELM], testPanels());
    // errorMessage: the SQL and the message of the cause, without the parameters.
    expect(report.error).toMatch(
      /: Failed query: insert into "managed_objects" \("discord_id"\) values \(\$1\): connection reset$/,
    );
    expect(report.error).not.toContain('secret-77');
  });

  it('builds the server so that the next plan is empty', async () => {
    const gw = new FakeGateway();
    const store = new FakeManagedStore();
    const panels = testPanels();
    const report = await applyAll(gw, store, [ELM], panels);
    expect(report.error).toBeNull();
    expect(report.executed).toBe(report.total);
    expect((await planFor(gw, store, [ELM], panels)).ops).toEqual([]);
  });

  it('gives the staff channel to R4/R5 only', async () => {
    const gw = new FakeGateway();
    const store = new FakeManagedStore();
    await applyAll(gw, store, [ELM], testPanels());
    const id = async (kind: 'role' | 'channel', key: string) =>
      (await store.find({ kind, key, allianceId: 1 }))?.discordId ?? '';
    const staff = gw.channels.get(await id('channel', 'staff'));
    const byId = new Map(staff?.overwrites.map((o) => [o.id, o]));
    expect(byId.get('everyone')?.deny).toBe(P.ViewChannel);
    expect((byId.get(await id('role', 'r4'))?.allow ?? 0n) & P.ViewChannel).toBe(P.ViewChannel);
    expect((byId.get(await id('role', 'r5'))?.allow ?? 0n) & VIEW & P.ViewChannel).toBe(P.ViewChannel);
    expect(byId.has(await id('role', 'member'))).toBe(false);
    expect(byId.get('bot')?.type).toBe('member');
  });

  it('shows a user with only the Moderator role every channel but ADMIN, TICKETS and WAR ROOM', async () => {
    const gw = new FakeGateway();
    const store = new FakeManagedStore();
    await applyAll(gw, store, [ELM], testPanels());
    const moderator = (await store.find({ kind: 'role', key: 'moderator', allianceId: null }))?.discordId;
    const bits = (c: SnapshotChannel, id: string | undefined, kind: 'allow' | 'deny') =>
      c.overwrites.find((o) => o.id === id)?.[kind] ?? 0n;
    // Discord applies @everyone first, then the role: the role's allow wins over the deny of @everyone.
    const can = (c: SnapshotChannel, bit: bigint) =>
      (bits(c, moderator, 'allow') & bit) !== 0n ||
      ((bits(c, moderator, 'deny') & bit) === 0n && (bits(c, 'everyone', 'deny') & bit) === 0n);
    const channels = [...gw.channels.values()];
    expect(
      channels
        .filter((c) => !can(c, P.ViewChannel))
        .map((c) => c.name)
        .sort(),
    ).toEqual(['bot-log', '⚔️ WAR ROOM', '🎫 TICKETS', '🔒 ADMIN'].sort());
    expect(
      channels
        .filter((c) => c.type !== 'category' && can(c, P.ViewChannel) && !can(c, P.SendMessages))
        .map((c) => c.name)
        .sort(),
    ).toEqual(
      [
        'announcements',
        'donations',
        'elm-announcements',
        'elm-events',
        'events',
        'gift-codes',
        'open-a-ticket',
        'rules',
        'suggestions',
        'supporters',
        'welcome',
      ].sort(),
    );
    const forum = channels.find((c) => c.name === 'suggestions');
    if (!forum) throw new Error('no forum');
    expect(can(forum, P.SendMessagesInThreads)).toBe(true);
    for (const c of channels)
      expect(bits(c, moderator, 'allow') & (P.ManageMessages | P.ManageThreads)).toBe(0n);
  });

  it('posts panels with their alliance context', async () => {
    const gw = new FakeGateway();
    const store = new FakeManagedStore();
    await applyAll(gw, store, [ELM], testPanels());
    const panel = await store.find({ kind: 'panel', key: 'staff', allianceId: 1 });
    const message = gw.messages.get(panel?.discordId ?? '');
    expect(message?.channelId).toBe(panel?.channelId);
    expect(message?.payload.embeds?.[0]?.data.title).toBe('staff:1');
  });

  it('only adds alliance objects and fixes shared permissions when an alliance joins later', async () => {
    const gw = new FakeGateway();
    const store = new FakeManagedStore();
    const panels = testPanels();
    await applyAll(gw, store, [], panels);
    const plan = await planFor(gw, store, [ELM], panels);
    for (const op of plan.ops) {
      if (op.op.startsWith('create_') || op.op === 'post_panel') expect(op.ref.allianceId).toBe(1);
    }
    expect(plan.ops.some((op) => op.op === 'set_overwrites' && op.ref.key === 'community')).toBe(true);
  });

  it('builds a forum with its tags and its panel as a pinned, locked post, and keeps them', async () => {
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
            channels: [
              {
                key: 'ideas',
                name: 'ideas',
                type: 'forum',
                reply: ['members'],
                panel: 'ideas',
                tags: ['Open'],
                allianceTags: true,
              },
            ],
          },
        ],
        allianceCategory: { key: 'alliance', name: '{TAG}', view: ['own-members'], channels: [] },
      }),
    );
    const gw = new FakeGateway();
    const store = new FakeManagedStore();
    const panels = testPanels(['ideas']);
    expect((await applyAll(gw, store, [ELM], panels, forumTemplate)).error).toBeNull();
    const forumId = (await store.find({ kind: 'channel', key: 'ideas', allianceId: null }))?.discordId ?? '';
    expect(gw.channels.get(forumId)?.type).toBe('forum');
    expect((await gw.forumTags(forumId))?.map((t) => [t.name, t.moderated])).toEqual([
      ['Open', true],
      ['ELM', true],
    ]);
    const panel = await store.find({ kind: 'panel', key: 'ideas', allianceId: null });
    const postId = panel?.discordId ?? '';
    expect(panel?.channelId).toBe(postId);
    expect(gw.posts.get(postId)).toMatchObject({ forumId, name: 'ideas:-', pinned: true, locked: true });
    expect(gw.messages.get(postId)?.payload.embeds?.[0]?.data.title).toBe('ideas:-');
    expect((await planFor(gw, store, [ELM], panels, forumTemplate)).ops).toEqual([]);
    const abc = { id: 2, tag: 'ABC' };
    const next = await planFor(gw, store, [ELM, abc], panels, forumTemplate);
    expect(next.ops.filter((o) => o.op === 'set_forum_tags').map((o) => o.ref.key)).toEqual(['ideas']);
  });

  it('gives a role the permissions of the template, below the bot, and puts them back when changed', async () => {
    const rolesTemplate = parseTemplate(
      stringify({
        version: 1,
        roles: [{ key: 'helper', name: 'Helper', permissions: ['ManageMessages'] }],
        allianceRoles: { member: '{TAG}', r4: '{TAG} R4', r5: '{TAG} R5' },
        categories: [],
        allianceCategory: { key: 'alliance', name: '{TAG}', view: ['own-members'], channels: [] },
      }),
    );
    const gw = new FakeGateway();
    const store = new FakeManagedStore();
    const panels = testPanels();
    expect((await applyAll(gw, store, [], panels, rolesTemplate)).error).toBeNull();
    const id = (await store.find({ kind: 'role', key: 'helper', allianceId: null }))?.discordId ?? '';
    const role = gw.roles.get(id);
    if (!role) throw new Error('role not created');
    expect(role).toMatchObject({ name: 'Helper', permissions: P.ManageMessages });
    expect(role.position).toBeLessThan(gw.botTopRolePosition);
    role.permissions = P.ManageMessages | P.KickMembers;
    const drifted = await planFor(gw, store, [], panels, rolesTemplate);
    expect(drifted.ops.map((o) => o.op)).toEqual(['set_role_permissions']);
    expect((await applyAll(gw, store, [], panels, rolesTemplate)).error).toBeNull();
    expect(gw.roles.get(id)?.permissions).toBe(P.ManageMessages);
    expect((await planFor(gw, store, [], panels, rolesTemplate)).ops).toEqual([]);
  });

  it('stops at the first failure and recovers on the next run', async () => {
    const gw = new FakeGateway();
    const store = new FakeManagedStore();
    const panels = testPanels();
    gw.failOn = 'createChannel';
    const failed = await applyAll(gw, store, [ELM], panels);
    expect(failed.error).toMatch(/^create text channel "welcome": simulated createChannel failure/);
    expect(failed.executed).toBeLessThan(failed.total);
    expect((await applyAll(gw, store, [ELM], panels)).error).toBeNull();
    expect((await planFor(gw, store, [ELM], panels)).ops).toEqual([]);
  });
});
