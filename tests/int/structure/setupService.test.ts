import { PermissionFlagsBits as P } from 'discord.js';
import pino from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { tempChannels, tickets } from '../../../src/core/db/schema.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { DrizzleManagedStore } from '../../../src/core/managed.ts';
import { AllianceRepo } from '../../../src/modules/structure/allianceRepo.ts';
import { describeOp } from '../../../src/modules/structure/planner.ts';
import { SetupService } from '../../../src/modules/structure/setupService.ts';
import { structureStrings } from '../../../src/modules/structure/strings.ts';
import { loadTemplate } from '../../../src/modules/structure/template.ts';
import { FakeGateway } from '../../fakes/fakeGateway.ts';
import { testPanels } from '../../fakes/testPanels.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
const template = loadTemplate('config');
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/** The panels of every module: no "panel not provided" issue. */
const ALL_PANELS = ['welcome', 'donations', 'admin', 'staff', 'tickets', 'suggestions', 'giftcodes'];

function setupWith(gw: FakeGateway, panelKinds?: string[]) {
  const managed = new DrizzleManagedStore(db);
  const alliances = new AllianceRepo(db);
  const service = new SetupService({
    db,
    gateway: () => gw,
    template: () => template,
    panels: testPanels(panelKinds),
    managed,
    alliances,
    adminRoleId: 'admin',
    logger: pino({ level: 'silent' }),
  });
  return { service, managed, alliances };
}

describe('SetupService', () => {
  it('builds the whole structure and is idempotent', async () => {
    const gw = new FakeGateway();
    const { service, managed } = setupWith(gw);
    const { report } = await service.apply();
    expect(report.error).toBeNull();
    // 3 roles, 9 categories, 16 channels, 3 panels (tickets, suggestions and giftcodes need their modules).
    expect(await managed.list()).toHaveLength(31);
    expect((await service.plan()).ops).toEqual([]);
  });

  it('runs one apply at a time, so overlapping runs never build twice', async () => {
    const gw = new FakeGateway();
    const { service } = setupWith(gw);
    const results = await Promise.allSettled([service.apply(), service.apply()]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(UserFacingError);
    expect(rejected[0]?.reason).toHaveProperty('message', structureStrings.setupInProgress);
    expect(fulfilled[0]?.value.report.error).toBeNull();
    const duplicates = (names: string[]) => names.filter((n, i) => names.indexOf(n) !== i);
    expect(duplicates([...gw.channels.values()].map((c) => c.name))).toEqual([]);
    expect(duplicates([...gw.roles.values()].map((r) => r.name))).toEqual([]);
    expect(service.isApplying()).toBe(false);
    expect((await service.plan()).ops).toEqual([]);
  });

  it('creates the objects of a new alliance on the next apply', async () => {
    const gw = new FakeGateway();
    const { service, alliances } = setupWith(gw);
    await service.apply();
    const elm = await alliances.create({ tag: 'ELM', name: 'Elmwood', kind: 'main', kid: 1234 });
    expect((await service.apply()).report.error).toBeNull();
    expect(await service.roleId('member', elm.id)).not.toBeNull();
    expect(await service.channelId('staff', elm.id)).not.toBeNull();
    expect((await service.plan()).ops).toEqual([]);
  });

  it('refreshes existing panels and replans deleted ones', async () => {
    const gw = new FakeGateway();
    const { service } = setupWith(gw);
    await service.apply();
    expect(await service.refreshPanels()).toBe(3);
    expect(await service.refreshPanels('admin')).toBe(1);
    const welcomeChannel = await service.channelId('welcome', null);
    for (const [id, m] of gw.messages) if (m.channelId === welcomeChannel) gw.messages.delete(id);
    expect(await service.refreshPanels()).toBe(2);
    expect((await service.plan()).ops.map((o) => o.op)).toEqual(['post_panel']);
  });

  it('keeps refreshing the other panels when Discord rejects one', async () => {
    const gw = new FakeGateway();
    const { service } = setupWith(gw);
    await service.apply();
    gw.failOn = 'editMessage';
    expect(await service.refreshPanels()).toBe(2);
    expect(await service.refreshPanels()).toBe(3);
  });

  it('refreshes a single panel strictly: a rejection throws, a missing message does not', async () => {
    const gw = new FakeGateway();
    const { service } = setupWith(gw);
    await service.apply();
    gw.failOn = 'editMessage';
    await expect(service.refreshPanel('admin', null)).rejects.toThrow(/simulated editMessage failure/);
    await expect(service.refreshPanel('admin', null)).resolves.toBeUndefined();
    const adminChannel = await service.channelId('bot-log', null);
    for (const [id, m] of gw.messages) if (m.channelId === adminChannel) gw.messages.delete(id);
    await expect(service.refreshPanel('admin', null)).resolves.toBeUndefined();
  });

  it('does not report temporary channels as unmanaged', async () => {
    const gw = new FakeGateway();
    const { service } = setupWith(gw);
    await service.apply();
    const parentId = (await service.categoryId('war-room', null)) ?? '';
    const temp = await gw.createChannel({ name: 'svs-plan', type: 'text', parentId });
    await gw.createChannel({ name: 'random', type: 'text', parentId });
    await db
      .insert(tempChannels)
      .values({ channelId: temp, createdBy: testIdentity('u'), expiresAt: new Date() });
    expect((await service.plan()).unmanaged.channels).toEqual(['random']);
  });

  it('does not report the channels of tickets not closed as unmanaged', async () => {
    const gw = new FakeGateway();
    const { service } = setupWith(gw);
    await service.apply();
    const parentId = (await service.categoryId('tickets', null)) ?? '';
    const open = await gw.createChannel({ name: 'ticket-0001-support', type: 'text', parentId });
    const left = await gw.createChannel({ name: 'ticket-0002-report', type: 'text', parentId });
    const at = new Date();
    const row = { authorId: testIdentity('u1'), formData: {}, lastActivityAt: at, createdAt: at };
    await db.insert(tickets).values([
      { ...row, type: 'support', channelId: open, cardMessageId: 'm1' },
      // A closed ticket whose channel Discord did not delete: worth listing.
      { ...row, type: 'report', channelId: left, cardMessageId: 'm2', status: 'closed' },
    ]);
    expect((await service.plan()).unmanaged.channels).toEqual(['ticket-0002-report']);
  });

  it('builds everything but #suggestions without Community, and adds it once Community is on', async () => {
    const gw = new FakeGateway();
    gw.community = false;
    const { service, managed } = setupWith(gw, ALL_PANELS);
    const { plan, report } = await service.apply();
    expect(report).toMatchObject({ error: null, executed: plan.ops.length });
    expect(plan.issues).toEqual([
      { blocking: false, message: 'Enable Community in Server Settings to create #suggestions.' },
    ]);
    // 3 roles, 9 categories, 15 channels, 5 panels.
    expect(await managed.list()).toHaveLength(32);
    expect(await service.channelId('suggestions', null)).toBeNull();
    gw.community = true;
    expect((await service.plan()).ops.map((o) => o.op)).toEqual([
      'create_channel',
      'set_forum_tags',
      'post_panel',
    ]);
    expect((await service.apply()).report.error).toBeNull();
    expect((await service.plan()).ops).toEqual([]);
  });

  it('keeps the #suggestions panel in a pinned, locked post and refreshes it there', async () => {
    const gw = new FakeGateway();
    const { service, managed } = setupWith(gw, ALL_PANELS);
    await service.apply();
    const forumId = (await service.channelId('suggestions', null)) ?? '';
    expect((await gw.forumTags(forumId))?.map((t) => t.name)).toEqual([
      'Open',
      'Under review',
      'Accepted',
      'Rejected',
      'Done',
    ]);
    const postId = (await managed.find({ kind: 'panel', key: 'suggestions', allianceId: null }))?.discordId;
    const post = gw.posts.get(postId ?? '');
    if (!post) throw new Error('no panel post');
    expect(post).toMatchObject({ forumId, pinned: true, locked: true });
    post.archived = true;
    expect(await service.refreshPanels('suggestions')).toBe(1);
    expect(post.archived).toBe(false);
    await gw.deletePost(post.id);
    expect((await service.plan()).ops.map((o) => o.op)).toEqual(['post_panel']);
  });

  it('gives the Moderator role its permissions, puts them back, and leaves the other roles alone', async () => {
    const gw = new FakeGateway();
    const { service, alliances } = setupWith(gw, ALL_PANELS);
    const elm = await alliances.create({ tag: 'ELM', name: 'Elmwood', kind: 'main', kid: 1234 });
    expect((await service.apply()).report.error).toBeNull();
    const role = async (key: string, allianceId: number | null) => {
      const found = gw.roles.get((await service.roleId(key, allianceId)) ?? '');
      if (!found) throw new Error(`role ${key} missing`);
      return found;
    };
    const moderator = await role('moderator', null);
    const bits = P.KickMembers | P.ModerateMembers | P.ManageMessages | P.ManageThreads;
    expect(moderator).toMatchObject({ name: 'Moderator', permissions: bits });
    expect(moderator.position).toBeLessThan(gw.botTopRolePosition);
    const others = [await role('guest', null), await role('diplomat', null), await role('member', elm.id)];
    expect(others.map((r) => r.permissions)).toEqual([0n, 0n, 0n]);
    moderator.permissions = P.ManageMessages | P.KickMembers;
    for (const r of others) r.permissions = P.ChangeNickname;
    expect((await service.plan()).ops.map(describeOp)).toEqual([
      'fix the server permissions of role "Moderator"',
    ]);
    expect((await service.apply()).report.error).toBeNull();
    expect(moderator.permissions).toBe(bits);
    expect(others.map((r) => r.permissions)).toEqual([P.ChangeNickname, P.ChangeNickname, P.ChangeNickname]);
    expect((await service.plan()).ops).toEqual([]);
  });

  it('refuses to apply while the bot role is below a managed role', async () => {
    const gw = new FakeGateway();
    const { service } = setupWith(gw);
    await service.apply();
    const guest = gw.roles.get((await service.roleId('guest', null)) ?? '');
    if (!guest) throw new Error('fixture');
    guest.position = 20;
    const { report } = await service.apply();
    expect(report).toMatchObject({ executed: 0, error: structureStrings.blockedByIssues });
  });
});
