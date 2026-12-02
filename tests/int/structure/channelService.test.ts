import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ChannelService } from '../../../src/modules/structure/channelService.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { actorOf, structureEnv } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function env() {
  const e = await structureEnv(db, {
    alliances: [
      { tag: 'ELM', kind: 'main' },
      { tag: 'ABC', kind: 'academy' },
    ],
  });
  const service = new ChannelService({
    gateway: () => e.gw,
    managed: e.managed,
    alliances: e.repo,
    audit: e.audit,
  });
  const elm = e.created[0]?.id ?? 0;
  const id = async (kind: 'category' | 'channel', key: string, allianceId: number | null) =>
    (await e.managed.find({ kind, key, allianceId }))?.discordId ?? '';
  return { ...e, service, elm, id };
}

describe('ChannelService', () => {
  it('lets an R4 create a channel in their alliance category, synced with it', async () => {
    const { service, gw, elm, id } = await env();
    const channelId = await service.create(actorOf(4, elm), {
      name: 'War Plans',
      type: 'text',
      categoryId: null,
    });
    const channel = gw.channels.get(channelId);
    const category = gw.channels.get(await id('category', 'alliance', elm));
    expect(channel).toMatchObject({ name: 'war-plans', parentId: category?.id });
    expect(channel?.overwrites).toEqual(category?.overwrites);
  });

  it('keeps R4s out of shared categories and members out of everything', async () => {
    const { service, elm, id } = await env();
    const community = await id('category', 'community', null);
    await expect(
      service.create(actorOf(4, elm), { name: 'x', type: 'text', categoryId: community }),
    ).rejects.toThrow(/can't manage channels/);
    await expect(
      service.create(actorOf(1, elm), { name: 'x', type: 'text', categoryId: null }),
    ).rejects.toThrow(/permission/);
    await expect(
      service.create(actorOf(5, elm), { name: 'x', type: 'text', categoryId: community }),
    ).resolves.toBeTypeOf('string');
  });

  it('lets an admin without an alliance create in a chosen alliance category', async () => {
    const { service, gw, elm, id } = await env();
    const category = await id('category', 'alliance', elm);
    const channelId = await service.create(actorOf(0, null, 'a', true), {
      name: 'from-panel',
      type: 'text',
      categoryId: category,
    });
    expect(gw.channels.get(channelId)?.parentId).toBe(category);
  });

  it('asks admins without an alliance to choose a category', async () => {
    const { service } = await env();
    await expect(
      service.create(actorOf(0, null, 'a', true), { name: 'x', type: 'text', categoryId: null }),
    ).rejects.toThrow(/Choose a category/);
  });

  it('renames and moves only within allowed categories', async () => {
    const { service, gw, elm, id } = await env();
    const r4 = actorOf(4, elm);
    const channelId = await service.create(r4, { name: 'plans', type: 'text', categoryId: null });
    await service.rename(r4, channelId, 'Rally Plans');
    expect(gw.channels.get(channelId)?.name).toBe('rally-plans');
    await expect(service.move(r4, channelId, await id('category', 'leadership', null))).rejects.toThrow(
      /can't manage/,
    );
    await expect(service.rename(r4, await id('channel', 'general', null), 'x')).rejects.toThrow(
      /can't manage/,
    );
  });

  it('never lets an R5 move a template channel, but still lets them move their own', async () => {
    const { service, gw, elm, id } = await env();
    const r5 = actorOf(5, elm);
    const community = await id('category', 'community', null);
    const leadership = await id('channel', 'leadership', null);
    const chat = await id('channel', 'chat', elm);
    const parents = [gw.channels.get(leadership)?.parentId, gw.channels.get(chat)?.parentId];
    await expect(service.move(r5, leadership, community)).rejects.toThrow(
      'This channel is part of the server template, so it cannot be moved, archived or deleted.',
    );
    await expect(service.move(r5, chat, community)).rejects.toThrow(/part of the server template/);
    expect([gw.channels.get(leadership)?.parentId, gw.channels.get(chat)?.parentId]).toEqual(parents);
    const custom = await service.create(r5, { name: 'plans', type: 'text', categoryId: null });
    await service.move(r5, custom, community);
    expect(gw.channels.get(custom)?.parentId).toBe(community);
  });

  it('archives custom channels but never template channels', async () => {
    const { service, gw, elm, id } = await env();
    const r4 = actorOf(4, elm);
    const archive = await id('category', 'archive', null);
    const custom = await service.create(r4, { name: 'old-plans', type: 'text', categoryId: null });
    await service.archive(r4, custom);
    expect(gw.channels.get(custom)?.parentId).toBe(archive);
    expect(gw.channels.get(custom)?.overwrites).toEqual(gw.channels.get(archive)?.overwrites);
    await expect(service.archive(r4, await id('channel', 'chat', elm))).rejects.toThrow(
      /part of the server template/,
    );
  });

  it('refuses to archive into a full ARCHIVE', async () => {
    const { service, gw, elm, id } = await env();
    const r4 = actorOf(4, elm);
    const archive = await id('category', 'archive', null);
    for (let i = 0; i < 50; i++)
      await gw.createChannel({ name: `old-${i}`, type: 'text', parentId: archive });
    const custom = await service.create(r4, { name: 'one-more', type: 'text', categoryId: null });
    await expect(service.archive(r4, custom)).rejects.toThrow(/ARCHIVE category is full/);
  });

  it('lets only admins delete, and only channels outside the template', async () => {
    const { service, gw, elm, id } = await env();
    const custom = await service.create(actorOf(4, elm), {
      name: 'temp-talk',
      type: 'text',
      categoryId: null,
    });
    await expect(service.remove(actorOf(5, elm), custom)).rejects.toThrow(/permission/);
    const admin = actorOf(0, null, 'a', true);
    await expect(service.remove(admin, await id('channel', 'chat', elm))).rejects.toThrow(
      /part of the server template/,
    );
    expect(await service.remove(admin, custom)).toBe('temp-talk');
    expect(gw.channels.has(custom)).toBe(false);
  });
});
