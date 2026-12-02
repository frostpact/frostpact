import { PermissionFlagsBits as P } from 'discord.js';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { allianceRolesOf } from '../../../src/core/actor.ts';
import { portalChannels } from '../../../src/core/db/schema.ts';
import { ALL_PERMISSIONS } from '../../../src/core/discordPermissions.ts';
import { PortalAuth } from '../../../src/modules/portal/auth/portalAuth.ts';
import { viewerOf, type Viewer } from '../../../src/modules/bridge/access.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { adminEnv, PERSONAS } from '../helpers/adminEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const LINKED = ['elm-chat', 'elm-announcements', 'elm-staff', 'general', 'oak-chat'] as const;

/** The template server of adminEnv with the five channels linked, and the way the portal builds a Viewer. */
async function setup() {
  const e = await adminEnv(db);
  const view = await e.gw.permissionView();
  const ids = new Map([...view.channels.values()].map((c) => [c.name, c.id]));
  const idOf = (name: string): string => {
    const id = ids.get(name);
    if (!id) throw new Error(`no channel ${name}`);
    return id;
  };
  const bridge = e.bridge;
  if (!bridge) throw new Error('adminEnv has no chat');
  // Linked in the reverse order of Discord, each a minute apart: the repository order is not the order of the list.
  const link = (channelId: string, minute: number, kind: 'linked' | 'ticket' = 'linked') =>
    db.insert(portalChannels).values({
      channelId,
      kind,
      webhookId: 'wh',
      webhookTokenEnc: 'enc',
      linkedAt: new Date(Date.UTC(2026, 10, 27, 9, minute)),
    });
  for (const [i, name] of [...LINKED].reverse().entries()) await link(idOf(name), i);
  const auth = new PortalAuth({
    identities: e.identities,
    members: e.members,
    gateway: () => e.gw,
    actors: e.actors,
    allianceRoles: async () => allianceRolesOf(await e.managed.list()),
    open: true,
  });
  const viewerFor = async (identityId: IdentityId): Promise<Viewer> => {
    const check = await auth.resolve(identityId);
    if (!check.ok) throw new Error(check.reason);
    return viewerOf({ person: check.who.person, info: check.who.info, roleIds: check.who.roleIds });
  };
  const names = async (viewer: Viewer) => (await bridge.access.visible(viewer)).map((v) => v.channel.name);
  const can = async (viewer: Viewer, name: string) =>
    (await bridge.access.inChannel(viewer, idOf(name)))?.can;
  return { e, bridge, link, idOf, viewerFor, names, can };
}

const addApproved = async (
  e: Awaited<ReturnType<typeof setup>>['e'],
  name: string,
  rank: 'R2' | 'R4',
  fid: string,
) => {
  const p = await portalPerson(db, name);
  await e.members.addApproved(
    p.id,
    e.elm.id,
    lookedUp(fid, { nickname: name }),
    rank,
    testIdentity(PERSONAS.vik.id),
    e.clock.now,
  );
  return p;
};

describe('ChannelAccess', () => {
  it('shows a member without Discord the channels their roles see, with what they can do there', async () => {
    const { e, viewerFor, names, can } = await setup();
    const sasha = await viewerFor((await addApproved(e, 'sasha', 'R2', '411111120')).id);
    expect(await names(sasha)).toEqual(['general', 'elm-announcements', 'elm-chat']);
    expect(await can(sasha, 'elm-chat')).toMatchObject({ view: true, write: true });
    expect(await can(sasha, 'general')).toMatchObject({ view: true, write: true });
    expect(await can(sasha, 'elm-announcements')).toMatchObject({
      view: true,
      write: false,
      manageMessages: false,
    });
    expect(await can(sasha, 'elm-staff')).toBeUndefined();
    expect(await can(sasha, 'oak-chat')).toBeUndefined();
  });

  it('gives an R4 with Discord the staff channel and the writing of the announcements', async () => {
    const { viewerFor, names, can } = await setup();
    const dax = await viewerFor(testIdentity(PERSONAS.dax.id));
    expect(dax.discordUserId).toBe(PERSONAS.dax.id);
    expect(await names(dax)).toEqual(['general', 'elm-announcements', 'elm-chat', 'elm-staff']);
    expect(await can(dax, 'elm-announcements')).toMatchObject({
      view: true,
      write: true,
      manageMessages: true,
    });
    expect(await can(dax, 'oak-chat')).toBeUndefined();
  });

  it('counts the overwrite of the member', async () => {
    const { e, idOf, viewerFor, names } = await setup();
    const dax = await viewerFor(testIdentity(PERSONAS.dax.id));
    const chat = idOf('elm-chat');
    const overwrites = (await e.gw.permissionView()).channels.get(chat)?.overwrites ?? [];
    await e.gw.setOverwrites(chat, [
      ...overwrites,
      { id: PERSONAS.dax.id, type: 'member', allow: 0n, deny: P.ViewChannel },
    ]);
    expect(await names(dax)).toEqual(['general', 'elm-announcements', 'elm-staff']);
  });

  it('shows an Administrator everything with every permission', async () => {
    const { viewerFor, names, can } = await setup();
    const root = await viewerFor(testIdentity(PERSONAS.root.id));
    expect(root.administrator).toBe(true);
    expect(await names(root)).toEqual(['general', 'elm-announcements', 'elm-chat', 'elm-staff', 'oak-chat']);
    expect(await can(root, 'elm-staff')).toEqual({
      view: true,
      write: true,
      attach: true,
      mentionEveryone: true,
      manageMessages: true,
    });
  });

  it('shows the server owner everything, even without the Administrator role', async () => {
    const { e, bridge, idOf, viewerFor, names, can } = await setup();
    const owner = '200000000000000009';
    e.gw.addMember(owner, { displayName: 'Owner', username: 'owner', owner: true, administrator: false });
    const viewer = await viewerFor(testIdentity(owner));
    expect(viewer.administrator).toBe(true);
    expect(await names(viewer)).toHaveLength(5);
    expect(await can(viewer, 'elm-announcements')).toMatchObject({
      view: true,
      write: true,
      manageMessages: true,
    });
    const view = await e.gw.permissionView();
    const staff = view.channels.get(idOf('elm-staff'));
    expect(staff && bridge.access.permissions(view, viewer, staff)).toBe(ALL_PERMISSIONS);
  });

  it('leaves out a linked channel that is gone from the server', async () => {
    const { e, idOf, viewerFor, names } = await setup();
    const root = await viewerFor(testIdentity(PERSONAS.root.id));
    e.gw.channels.delete(idOf('oak-chat'));
    expect(await names(root)).toEqual(['general', 'elm-announcements', 'elm-chat', 'elm-staff']);
  });

  it('lists the channels in the order of Discord: categories by position, then channels', async () => {
    const { e, bridge, link, idOf, viewerFor } = await setup();
    const root = await viewerFor(testIdentity(PERSONAS.root.id));
    // A channel with no category, linked last: it still comes first. Positions are per category, as in discord.js.
    e.gw.channels.set('9001', {
      id: '9001',
      name: 'lobby',
      type: 'text',
      parentId: null,
      overwrites: [],
    });
    await link('9001', 30);
    const listed = await bridge.access.visible(root);
    expect(listed.map((v) => [v.category?.name, v.channel.name])).toEqual([
      [undefined, 'lobby'],
      ['📢 COMMUNITY', 'general'],
      ['🛡️ ELM', 'elm-announcements'],
      ['🛡️ ELM', 'elm-chat'],
      ['🛡️ ELM', 'elm-staff'],
      ['🛡️ OAK', 'oak-chat'],
    ]);
    expect(listed.map((v) => v.link.channelId)).toEqual(
      ['general', 'elm-announcements', 'elm-chat', 'elm-staff', 'oak-chat'].map(idOf).toSpliced(0, 0, '9001'),
    );
  });

  it('gives a person waiting for the review only what @everyone has: none of the channels', async () => {
    const { e, viewerFor, names } = await setup();
    const eli = await portalPerson(db, 'eli');
    await e.members.submitRequest(eli.id, e.elm.id, lookedUp('411111113'), e.clock.now);
    expect(await names(await viewerFor(eli.id))).toEqual([]);
  });

  it('answers canView from a view and null from inChannel for a hidden channel', async () => {
    const { e, bridge, idOf, viewerFor } = await setup();
    const sasha = await viewerFor((await addApproved(e, 'sasha', 'R2', '411111120')).id);
    const view = await e.gw.permissionView();
    expect(bridge.access.canView(view, sasha, idOf('elm-chat'))).toBe(true);
    expect(bridge.access.canView(view, sasha, idOf('elm-staff'))).toBe(false);
    expect(bridge.access.canView(view, sasha, 'missing')).toBe(false);
    expect(await bridge.access.inChannel(sasha, idOf('elm-staff'))).toBeNull();
    expect((await bridge.access.inChannel(sasha, idOf('elm-chat')))?.link.channelId).toBe(idOf('elm-chat'));
  });

  it('leaves the tickets and the suggestions out of the list of the chat, and keeps them in memory', async () => {
    const { bridge, link, idOf, viewerFor, names } = await setup();
    await link(idOf('elm-events'), 40, 'ticket');
    const root = await viewerFor(testIdentity(PERSONAS.root.id));
    expect(await names(root)).not.toContain('elm-events');
    // The page of a ticket opens it: an Admin sees it, as a ticket.
    expect((await bridge.access.inChannel(root, idOf('elm-events')))?.link.kind).toBe('ticket');
    await bridge.linked.refresh();
    expect(bridge.linked.place(idOf('elm-events'))).toEqual({ kind: 'ticket', parentId: null });
    expect(bridge.linked.place(idOf('elm-chat'))).toEqual({ kind: 'linked', parentId: null });
  });
});
