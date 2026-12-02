import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bridgeMessages, suggestions, ticketParticipants, tickets } from '../../../src/core/db/schema.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import { viewerOf, type AccessHolder, type Viewer } from '../../../src/modules/bridge/access.ts';
import type { LinkedPlace } from '../../../src/modules/bridge/linked.ts';
import type { PortalMentionCandidate } from '../../../src/modules/portal/api/types.ts';
import {
  keptMentions,
  resolveMentions,
  type MentionContext,
} from '../../../src/modules/portal/chat/mentions.ts';
import { MentionPushes } from '../../../src/modules/portal/push/mentions.ts';
import { ticketOverwrites } from '../../../src/modules/tickets/access.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const EVERYTHING = { view: true, write: true, attach: true, mentionEveryone: true, manageMessages: true };

/**
 * chatEnv with two places (a ticket and a suggestion) made by hand: the ticket of Sasha (no Discord, a participant of her own ticket) in
 * a channel hidden but for the staff of ELM, and a post of #suggestions with the row of its forum.
 */
async function setup(opts: { pushes?: boolean } = {}) {
  const e = await chatEnv(db, {}, opts);
  const { bridge } = e;
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const olga = await e.approved('olga', 'R2', '411111121');
  const dax = await e.approvedPersona('dax', 'R4', '411111122');
  const mira = testIdentity(PERSONAS.mira.id);
  const root = testIdentity(PERSONAS.root.id);

  /** A row of portal_channels with a webhook of the fake server, and the place in memory. */
  const addPlace = async (channelId: string, hook: { id: string; token: string }, place: LinkedPlace) => {
    await bridge.repo.insertChannel({
      channelId,
      kind: place.kind,
      parentId: place.parentId,
      webhookId: hook.id,
      webhookTokenEnc: bridge.vault.seal(channelId, hook.token),
      linkedBy: null,
      linkedAt: e.clock.now,
    });
    bridge.linked.add(channelId, place);
  };

  /** A channel of a ticket as the bot makes it, with its row of tickets (open) and its row of portal_channels. */
  const openTicket = async (
    name: string,
    authorId: IdentityId,
    staffRoleIds: readonly string[],
    formData: unknown = { type: 'support', topic: 'Nickname', description: 'My name is wrong' },
  ) => {
    const category = (await e.setup.categoryId('tickets', null)) ?? '';
    const channelId = await e.gw.createChannel({
      name,
      type: 'text',
      parentId: category,
      overwrites: ticketOverwrites({
        everyoneRoleId: 'everyone',
        botUserId: 'bot',
        authorDiscordId: null,
        staffRoleIds,
      }),
    });
    const [row] = await db
      .insert(tickets)
      .values({
        type: name.endsWith('report') ? 'report' : 'support',
        authorId,
        allianceId: e.elm.id,
        channelId,
        status: 'open',
        formData,
        lastActivityAt: e.clock.now,
        createdAt: e.clock.now,
      })
      .returning();
    if (!row) throw new Error('no ticket');
    await db.insert(ticketParticipants).values({ ticketId: row.id, identityId: authorId });
    await addPlace(channelId, await e.gw.createWebhook(channelId, 'Test portal', null), {
      kind: 'ticket',
      parentId: null,
    });
    await bridge.linked.syncParticipants(channelId);
    return { channelId, ticketId: row.id };
  };

  const elmStaff = [await e.role('r4', e.elm.id), await e.role('r5', e.elm.id)];
  const { channelId: ticket, ticketId } = await openTicket('ticket-0001-support', sasha.id, elmStaff);

  // A post of #suggestions: the row of the forum holds the webhook, the row of the thread a copy of it.
  const forumId = (await e.setup.channelId('suggestions', null)) ?? '';
  const thread = await e.gw.createPost(forumId, {
    name: 'Idea',
    message: { content: 'card', allowedMentions: { parse: [] } },
    tagIds: [],
  });
  await db.insert(suggestions).values({
    allianceId: e.elm.id,
    authorId: sasha.id,
    anonymous: false,
    title: 'Idea',
    body: 'card',
    authorName: 'Sasha',
    status: 'open',
    threadId: thread,
    createdAt: e.clock.now,
  });
  const forumHook = await e.gw.createWebhook(forumId, 'Test portal', null);
  await addPlace(forumId, forumHook, { kind: 'suggestion', parentId: null });
  await addPlace(thread, forumHook, { kind: 'suggestion', parentId: forumId });

  const viewerFor = async (id: IdentityId): Promise<Viewer> => {
    const check = await e.services.auth.resolve(id);
    if (!check.ok) throw new Error(check.reason);
    return viewerOf({ person: check.who.person, info: check.who.info, roleIds: check.who.roleIds });
  };
  const can = async (id: IdentityId, channelId: string) =>
    (await bridge.access.inChannel(await viewerFor(id), channelId))?.can ?? null;
  const visibleIds = async (id: IdentityId) => bridge.access.visibleIds(await viewerFor(id));
  return {
    ...e,
    sasha,
    olga,
    dax,
    mira,
    root,
    ticket,
    ticketId,
    forumId,
    thread,
    elmStaff,
    openTicket,
    viewerFor,
    can,
    visibleIds,
  };
}

describe('the places of the portal: a ticket', () => {
  it('lets in its participant without Discord, its staff and the Admins, and nobody else', async () => {
    const e = await setup();
    expect(await e.can(e.sasha.id, e.ticket)).toEqual({
      view: true,
      write: true,
      attach: true,
      mentionEveryone: false,
      manageMessages: false,
    });
    expect((await e.bridge.access.inChannel(await e.viewerFor(e.sasha.id), e.ticket))?.link).toMatchObject({
      channelId: e.ticket,
      kind: 'ticket',
    });
    // Olga: approved in the same alliance, not in the ticket.
    expect(await e.can(e.olga.id, e.ticket)).toBeNull();
    expect(await e.can(e.dax, e.ticket)).toMatchObject({ view: true, manageMessages: true });
    // Mira: R4, but of OAK.
    expect(await e.can(e.mira, e.ticket)).toBeNull();
    expect(await e.can(e.root, e.ticket)).toEqual(EVERYTHING);
  });

  it('counts a participant only when the check names the person', async () => {
    const e = await setup();
    const sasha = await e.viewerFor(e.sasha.id);
    const view = await e.gw.permissionView();
    const nobody: AccessHolder = { roleIds: sasha.roleIds, discordUserId: null, administrator: false };
    expect(e.bridge.access.canView(view, nobody, e.ticket)).toBe(false);
    expect(e.bridge.access.canView(view, { ...nobody, identityId: e.sasha.id }, e.ticket)).toBe(true);
    // The roles alone never give an author's place: Olga with the very same roles stays out.
    expect(e.bridge.access.canView(view, { ...nobody, identityId: e.olga.id }, e.ticket)).toBe(false);
  });

  it('never gives a person with Discord the access of a participant: the overwrite of the channel decides', async () => {
    const e = await setup();
    const vik = testIdentity(PERSONAS.vik.id);
    const view = await e.gw.permissionView();
    e.bridge.linked.setParticipants(e.ticket, [e.sasha.id, testIdentity(PERSONAS.mira.id)]);
    // Mira is in the set by mistake: her snowflake has no overwrite and her roles (OAK) none, so she stays out.
    expect(await e.can(e.mira, e.ticket)).toBeNull();
    expect(
      e.bridge.access.canView(
        view,
        { roleIds: [], discordUserId: PERSONAS.mira.id, administrator: false, identityId: e.mira },
        e.ticket,
      ),
    ).toBe(false);
    // Vik (R5 of ELM, with Discord) sees it through the staff role of the channel.
    expect(await e.can(vik, e.ticket)).toMatchObject({ view: true, write: true, manageMessages: true });
  });

  it('gives nothing to a set of participants on a place that is not a ticket', async () => {
    const e = await setup();
    e.bridge.linked.setParticipants(e.idOf('elm-staff'), [e.sasha.id]);
    e.bridge.linked.setParticipants(e.thread, [e.olga.id]);
    expect(await e.can(e.sasha.id, e.idOf('elm-staff'))).toBeNull();
    // The forum hidden from the members of ELM: the set of the thread does not bring Olga back.
    const forum = e.gw.channels.get(e.forumId);
    const member = await e.role('member', e.elm.id);
    await e.gw.setOverwrites(e.forumId, forum?.overwrites.filter((o) => o.id !== member) ?? []);
    expect(await e.can(e.olga.id, e.thread)).toBeNull();
  });

  it('takes the participants from memory: who is in the set is in, who left it is out', async () => {
    const e = await setup();
    e.bridge.linked.setParticipants(e.ticket, [e.olga.id]);
    expect(await e.can(e.olga.id, e.ticket)).toMatchObject({ view: true, write: true });
    expect(await e.can(e.sasha.id, e.ticket)).toBeNull();
    expect(e.bridge.linked.isParticipant(e.ticket, e.olga.id)).toBe(true);
    expect(e.bridge.linked.isParticipant(e.ticket, e.sasha.id)).toBe(false);
  });

  it('fails closed: participants not loaded, a ticket unknown to memory, a channel gone', async () => {
    const e = await setup();
    // A second ticket of Olga: rows in the database, the place in memory, the participants never read.
    const category = (await e.setup.categoryId('tickets', null)) ?? '';
    const other = await e.gw.createChannel({
      name: 'ticket-0002-support',
      type: 'text',
      parentId: category,
      overwrites: ticketOverwrites({
        everyoneRoleId: 'everyone',
        botUserId: 'bot',
        authorDiscordId: null,
        staffRoleIds: e.elmStaff,
      }),
    });
    const [row] = await db
      .insert(tickets)
      .values({
        type: 'support',
        authorId: e.olga.id,
        allianceId: e.elm.id,
        channelId: other,
        status: 'open',
        formData: { type: 'support', topic: 'Nickname', description: 'x' },
        lastActivityAt: e.clock.now,
        createdAt: e.clock.now,
      })
      .returning();
    await db.insert(ticketParticipants).values({ ticketId: row?.id ?? 0, identityId: e.olga.id });
    const hook = await e.gw.createWebhook(other, 'Test portal', null);
    await e.bridge.repo.insertChannel({
      channelId: other,
      kind: 'ticket',
      parentId: null,
      webhookId: hook.id,
      webhookTokenEnc: e.bridge.vault.seal(other, hook.token),
      linkedBy: null,
      linkedAt: e.clock.now,
    });
    // Not in memory at all: the row alone is not a participant.
    expect(await e.can(e.olga.id, other)).toBeNull();
    // In memory as a ticket, the participants not loaded yet: still out.
    e.bridge.linked.add(other, { kind: 'ticket', parentId: null });
    expect(await e.can(e.olga.id, other)).toBeNull();
    // The staff sees it through its roles either way.
    expect(await e.can(e.dax, other)).toMatchObject({ view: true });
    await e.bridge.linked.syncParticipants(other);
    expect(await e.can(e.olga.id, other)).toMatchObject({ view: true, write: true });
    // The channel deleted on Discord: nobody, not even an Admin.
    e.gw.channels.delete(e.ticket);
    expect(await e.can(e.sasha.id, e.ticket)).toBeNull();
    expect(await e.can(e.root, e.ticket)).toBeNull();
    const view = await e.gw.permissionView();
    expect(e.bridge.access.canView(view, await e.viewerFor(e.sasha.id), e.ticket)).toBe(false);
    // A place nobody linked: no row, nothing.
    expect(await e.bridge.access.inChannel(await e.viewerFor(e.root), 'missing')).toBeNull();
    expect(e.bridge.access.canView(view, await e.viewerFor(e.root), 'missing')).toBe(false);
  });

  it('keeps an R4 without Discord to the roles of the channel: a report on a Moderator is for the Admins only', async () => {
    const e = await setup();
    // Nina: R4 of ELM without Discord, the staff of the ELM support ticket through her roles.
    const nina = await e.approved('nina', 'R4', '411111125');
    expect(await e.can(nina.id, e.ticket)).toMatchObject({ view: true, write: true, manageMessages: true });
    // A report on a Moderator: no staff role in the channel, only the Admins and its participants.
    const report = await e.openTicket('ticket-0003-report', e.olga.id, [], {
      type: 'report',
      reportedUserId: 'mod',
      reportedModerator: true,
      what: 'x',
    });
    expect(await e.can(nina.id, report.channelId)).toBeNull();
    expect(await e.can(e.dax, report.channelId)).toBeNull();
    expect(await e.can(e.sasha.id, report.channelId)).toBeNull();
    expect(await e.can(e.root, report.channelId)).toEqual(EVERYTHING);
    expect(await e.can(e.olga.id, report.channelId)).toMatchObject({ view: true, write: true });
  });
});

describe('the places of the portal: a thread of #suggestions', () => {
  it('has the permissions of its forum: Sasha reads and answers, a person waiting sees nothing', async () => {
    const e = await setup();
    expect(await e.can(e.sasha.id, e.thread)).toMatchObject({ view: true, write: true });
    expect(await e.can(e.mira, e.thread)).toMatchObject({ view: true, write: true });
    const eli = await portalPerson(db, 'eli');
    await e.members.submitRequest(eli.id, e.elm.id, lookedUp('411111113'), e.clock.now);
    expect(await e.can(eli.id, e.thread)).toBeNull();
  });

  it('follows the forum, not any channel the person sees', async () => {
    const e = await setup();
    // OAK loses the forum (its roles leave the overwrites): Mira still sees her channels, not the thread.
    const forum = e.gw.channels.get(e.forumId);
    if (!forum) throw new Error('no forum');
    const oakRoles = [
      await e.role('member', e.oak.id),
      await e.role('r4', e.oak.id),
      await e.role('r5', e.oak.id),
    ];
    expect(forum.overwrites.some((o) => oakRoles.includes(o.id))).toBe(true);
    await e.gw.setOverwrites(
      e.forumId,
      forum.overwrites.filter((o) => !oakRoles.includes(o.id)),
    );
    expect(await e.can(e.mira, e.idOf('oak-chat'))).toMatchObject({ view: true });
    expect(await e.can(e.mira, e.thread)).toBeNull();
    expect(await e.can(e.sasha.id, e.thread)).toMatchObject({ view: true });
    // The forum gone: its threads go with it.
    e.gw.channels.delete(e.forumId);
    expect(await e.can(e.sasha.id, e.thread)).toBeNull();
    expect(await e.can(e.root, e.thread)).toBeNull();
  });

  it('is read only once the suggestion is closed, and when no suggestion holds it', async () => {
    const e = await setup();
    await db.update(suggestions).set({ status: 'done' }).where(eq(suggestions.threadId, e.thread));
    expect(await e.can(e.sasha.id, e.thread)).toEqual({
      view: true,
      write: false,
      attach: false,
      mentionEveryone: false,
      manageMessages: false,
    });
    expect(await e.can(e.root, e.thread)).toMatchObject({ view: true, write: false, attach: false });
    await db.update(suggestions).set({ status: 'rejected' }).where(eq(suggestions.threadId, e.thread));
    expect(await e.can(e.sasha.id, e.thread)).toMatchObject({ view: true, write: false });
    await db.update(suggestions).set({ status: 'accepted' }).where(eq(suggestions.threadId, e.thread));
    expect(await e.can(e.sasha.id, e.thread)).toMatchObject({ view: true, write: true });
    await db.delete(suggestions).where(eq(suggestions.threadId, e.thread));
    expect(await e.can(e.sasha.id, e.thread)).toMatchObject({ view: true, write: false });
  });

  it('is nothing when its parent in memory is not a forum: a channel of the chat or a ticket', async () => {
    const e = await setup();
    // Sasha sees #elm-chat and is in the ticket, Dax is its staff, Root is an Admin: none of them sees the thread.
    for (const parentId of [e.idOf('elm-chat'), e.ticket]) {
      e.bridge.linked.add(e.thread, { kind: 'suggestion', parentId });
      for (const who of [e.sasha.id, e.dax, e.root]) expect(await e.can(who, e.thread)).toBeNull();
      const view = await e.gw.permissionView();
      expect(e.bridge.access.canView(view, await e.viewerFor(e.root), e.thread)).toBe(false);
    }
    e.bridge.linked.add(e.thread, { kind: 'suggestion', parentId: e.forumId });
    expect(await e.can(e.sasha.id, e.thread)).toMatchObject({ view: true, write: true });
  });

  it('is nothing when memory does not know it as a thread', async () => {
    const e = await setup();
    e.bridge.linked.delete(e.thread);
    expect(await e.can(e.sasha.id, e.thread)).toBeNull();
    expect(await e.can(e.root, e.thread)).toBeNull();
  });

  it('never opens the row of the forum, which only holds the webhook of its threads', async () => {
    const e = await setup();
    expect(await e.can(e.sasha.id, e.forumId)).toBeNull();
    expect(await e.can(e.root, e.forumId)).toBeNull();
    expect(await e.visibleIds(e.sasha.id)).not.toContain(e.forumId);
    expect(await e.visibleIds(e.root)).not.toContain(e.forumId);
  });
});

describe('the places a person sees', () => {
  it('are the channels of the chat, the tickets and the threads: the list of the chat stays the linked ones', async () => {
    const e = await setup();
    expect([...(await e.visibleIds(e.sasha.id))].sort()).toEqual(
      [e.idOf('general'), e.idOf('elm-announcements'), e.idOf('elm-chat'), e.ticket, e.thread].sort(),
    );
    const mira = await e.visibleIds(e.mira);
    expect(mira.has(e.ticket)).toBe(false);
    expect(mira.has(e.thread)).toBe(true);
    expect(mira.has(e.idOf('oak-chat'))).toBe(true);
    const listed = await e.bridge.access.visible(await e.viewerFor(e.root));
    expect(listed.map((v) => v.link.kind)).toEqual(['linked', 'linked', 'linked', 'linked', 'linked']);
    expect(listed.map((v) => v.link.channelId)).not.toContain(e.ticket);
    expect(listed.map((v) => v.link.channelId)).not.toContain(e.thread);
  });
});

describe('LinkedChannels', () => {
  it('reads again the kind and the forum of every row, and the people without Discord of the open tickets', async () => {
    const e = await setup();
    // Dax (with Discord) added to the ticket: a row of ticket_participants, never a participant in memory.
    await db.insert(ticketParticipants).values({ ticketId: e.ticketId, identityId: e.dax });
    for (const id of e.bridge.linked.ids()) e.bridge.linked.delete(id);
    expect(e.bridge.linked.ids()).toEqual([]);
    await e.bridge.linked.refresh();
    expect(e.bridge.linked.place(e.ticket)).toEqual({ kind: 'ticket', parentId: null });
    expect(e.bridge.linked.place(e.thread)).toEqual({ kind: 'suggestion', parentId: e.forumId });
    expect(e.bridge.linked.place(e.forumId)).toEqual({ kind: 'suggestion', parentId: null });
    expect(e.bridge.linked.place(e.idOf('elm-chat'))).toEqual({ kind: 'linked', parentId: null });
    expect(e.bridge.linked.place('missing')).toBeNull();
    expect(e.bridge.linked.ids()).toHaveLength(8);
    expect(e.bridge.linked.has(e.ticket)).toBe(true);
    expect(e.bridge.linked.isParticipant(e.ticket, e.sasha.id)).toBe(true);
    expect(e.bridge.linked.isParticipant(e.ticket, e.dax)).toBe(false);
    expect(await e.can(e.sasha.id, e.ticket)).toMatchObject({ view: true });
    // Closed: its people are not read any more (the channel goes away with it).
    await db.update(tickets).set({ status: 'closed' }).where(eq(tickets.id, e.ticketId));
    await e.bridge.linked.refresh();
    expect(e.bridge.linked.isParticipant(e.ticket, e.sasha.id)).toBe(false);
    expect(await e.can(e.sasha.id, e.ticket)).toBeNull();
  });

  it('reads the participants of one channel again after an Add user', async () => {
    const e = await setup();
    await db.insert(ticketParticipants).values({ ticketId: e.ticketId, identityId: e.olga.id });
    expect(e.bridge.linked.isParticipant(e.ticket, e.olga.id)).toBe(false);
    await e.bridge.linked.syncParticipants(e.ticket);
    expect(e.bridge.linked.isParticipant(e.ticket, e.olga.id)).toBe(true);
    expect(e.bridge.linked.isParticipant(e.ticket, e.sasha.id)).toBe(true);
    // A ticket in closing keeps its people until it is closed.
    await db.update(tickets).set({ status: 'closing' }).where(eq(tickets.id, e.ticketId));
    await e.bridge.linked.syncParticipants(e.ticket);
    expect(e.bridge.linked.isParticipant(e.ticket, e.olga.id)).toBe(true);
    e.bridge.linked.delete(e.ticket);
    expect(e.bridge.linked.has(e.ticket)).toBe(false);
    expect(e.bridge.linked.isParticipant(e.ticket, e.olga.id)).toBe(false);
  });
});

describe('the mentions in a ticket', () => {
  it('offers the participants to the mentions route, not the approved people outside the ticket', async () => {
    const e = await setup();
    const cookie = await e.portalCookie(e.dax);
    const res = await e.portalGet(`/api/portal/channels/${e.ticket}/mentions?q=`, cookie);
    expect(res.status).toBe(200);
    const tokens = ((await res.json()) as { people: PortalMentionCandidate[] }).people.map((p) => p.token);
    expect(tokens).toContain(`<portal:${e.sasha.id}>`);
    expect(tokens).not.toContain(`<portal:${e.olga.id}>`);
    // Olga cannot even ask.
    const olga = await e.portalCookie(e.olga.id);
    expect((await e.portalGet(`/api/portal/channels/${e.ticket}/mentions?q=`, olga)).status).toBe(403);
  });

  it('resolves and keeps a mention of a participant, and leaves one of an outsider as text', async () => {
    const e = await setup();
    const chat = e.services.chat;
    if (!chat) throw new Error('no chat');
    const ctx: MentionContext = {
      view: await e.gw.permissionView(),
      channelId: e.ticket,
      access: e.bridge.access,
      identities: e.identities,
      members: e.members,
      names: chat.names,
      allianceRoles: await e.portalDeps.allianceRoles(),
    };
    const toSasha = await resolveMentions(`hi <portal:${e.sasha.id}>`, ctx);
    expect(toSasha).toMatchObject({ content: 'hi @Sasha', mentioned: [e.sasha.id] });
    const toOlga = await resolveMentions(`hi <portal:${e.olga.id}>`, ctx);
    expect(toOlga).toMatchObject({ content: 'hi @Olga', mentioned: [] });
    expect(await keptMentions('again @Sasha', [e.sasha.id], ctx)).toEqual([e.sasha.id]);
    expect(await keptMentions('again @Olga', [e.olga.id], ctx)).toEqual([]);
  });

  it('keeps a mention written as Discord writes it: in italic, in other capitals, not inside a word', async () => {
    const e = await setup();
    const chat = e.services.chat;
    if (!chat) throw new Error('no chat');
    const ctx: MentionContext = {
      view: await e.gw.permissionView(),
      channelId: e.ticket,
      access: e.bridge.access,
      identities: e.identities,
      members: e.members,
      names: chat.names,
      allianceRoles: await e.portalDeps.allianceRoles(),
    };
    expect(await keptMentions('again _@Sasha_', [e.sasha.id], ctx)).toEqual([e.sasha.id]);
    expect(await keptMentions('again @SASHA', [e.sasha.id], ctx)).toEqual([e.sasha.id]);
    expect(await keptMentions('again x_@Sasha', [e.sasha.id], ctx)).toEqual([]);
  });
});

describe('the inbox in a ticket', () => {
  it('saves what is written on Discord in the channel of a ticket, and finds the participants named in it', async () => {
    const e = await setup();
    const id = e.gw.addChatMessage(e.ticket, PERSONAS.dax.id, 'Hi @Sasha, can you send a screenshot?');
    expect(await e.bridge.inbox.created(e.gw.chatOf(id))).toBe('saved');
    const [row] = await db.select().from(bridgeMessages).where(eq(bridgeMessages.channelId, e.ticket));
    expect(row).toMatchObject({ discordMessageId: id, mentionedIdentityIds: [e.sasha.id] });
    // Olga is not in the ticket: her name is only text.
    const other = e.gw.addChatMessage(e.ticket, PERSONAS.dax.id, 'and @Olga?');
    expect(await e.bridge.inbox.created(e.gw.chatOf(other))).toBe('saved');
    expect((await e.bridge.repo.byDiscordId(other))?.mentionedIdentityIds).toEqual([]);
  });
});

describe('the pushes of a message in a ticket', () => {
  it('reach a participant without Discord while she is in the ticket, as a `ticket`, and nobody once she is out', async () => {
    const e = await setup({ pushes: true });
    // The listeners stay off: the test hands the messages to the pushes itself.
    e.stopListeners();
    e.gw.now = () => e.clock.now;
    await e.subscribeFor(e.sasha.id, 'sasha');
    const chat = e.services.chat;
    if (!chat) throw new Error('no chat');
    const pushes = new MentionPushes({
      live: e.live,
      chat,
      push: e.portalDeps.push,
      watching: e.services.watching,
      identities: e.identities,
      members: e.members,
      allianceRoles: e.portalDeps.allianceRoles,
      gateway: () => e.gw,
      now: () => e.clock.now,
    });
    /** Dax names Sasha in the ticket on Discord; the row says she is mentioned, whatever the inbox found. */
    const mention = async (content: string) => {
      // A second after the link: a message at linkedAt counts as written before it and pushes nothing.
      e.clock.now = new Date(e.clock.now.getTime() + 1000);
      const id = e.gw.addChatMessage(e.ticket, PERSONAS.dax.id, content);
      expect(await e.bridge.inbox.created(e.gw.chatOf(id))).toBe('saved');
      await db
        .update(bridgeMessages)
        .set({ mentionedIdentityIds: [e.sasha.id] })
        .where(eq(bridgeMessages.discordMessageId, id));
      await pushes.handle((await e.bridge.repo.byDiscordId(id))?.id ?? 0);
      await e.settle();
    };
    await mention('Hi @Sasha');
    expect(e.pushSender.sent.map((s) => s.endpoint)).toEqual(['https://fcm.googleapis.com/fcm/send/sasha']);
    // She is in the ticket (its author): its one push is the `ticket`, mentioned as she is.
    expect(e.pushSender.sent.map((s) => s.payload.type)).toEqual(['ticket']);
    e.pushSender.clear();
    // Named in the message, but no longer in the ticket: no push.
    e.bridge.linked.setParticipants(e.ticket, []);
    await mention('Hi again @Sasha');
    expect(e.pushSender.sent).toEqual([]);
  });
});
