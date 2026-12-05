import { eq } from 'drizzle-orm';
import {
  aiCalls,
  aiSettings,
  aiUsage,
  auditLog,
  eventOccurrences,
  eventRsvps,
  events,
  giftCodeRedemptions,
  giftCodes,
  giftCodeQueue,
  interactionSessions,
  portalChannels,
  portalSilences,
  loginLinks,
  jobs,
  identities,
  members,
  donations,
  donationsPanel,
  suggestions,
  ticketParticipants,
  tempChannels,
  tickets,
  translationRequests,
  translations,
} from '../../src/core/db/schema.ts';
import type { IdentityId } from '../../src/core/identity/types.ts';
import type { Db } from '../../src/core/db/client.ts';
import { IdentityRepo } from '../../src/core/identity/identityRepo.ts';
import { MemberRepo } from '../../src/modules/members/memberRepo.ts';
import type { SetupService } from '../../src/modules/structure/setupService.ts';
import { lookedUp } from '../fakes/accountData.ts';
import type { FakeGateway } from '../fakes/fakeGateway.ts';
import { seedPeople } from '../helpers/people.ts';
import type { ActorService } from '../../src/core/actor.ts';
import type { BridgeServices } from '../../src/modules/bridge/services.ts';
import { PERSONAS } from '../int/helpers/adminEnv.ts';
import { pngWithText } from '../fixtures/images.ts';
import { announcement, announcementView } from '../../src/modules/events/render.ts';
import { toEvent, toOccurrence } from '../../src/modules/events/eventRepo.ts';
import type { FakeCdn } from '../fakes/fakeCdn.ts';
import { PermissionFlagsBits as P } from 'discord.js';
import type { ResolvedOverwrite } from '../../src/core/gateway/types.ts';
import type { Actor } from '../../src/core/permissions.ts';
import type { SuggestionService } from '../../src/modules/suggestions/suggestionService.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface SeedEnv {
  db: Db;
  gw: FakeGateway;
  setup: SetupService;
  elm: { id: number };
  oak: { id: number };
  /** The chat of the portal: the seed links two channels and writes in them; without it the seed has no chat. */
  bridge?: BridgeServices | null;
  actors?: ActorService;
  cdn?: FakeCdn;
  /** The service of the suggestions: the seed makes the suggestion of Vik with it (audit, post, signature). */
  suggestions?: SuggestionService;
}

/** The channels of the server the chat stories read and change. */
const CHAT_CHANNELS = ['elm-chat', 'general', 'elm-events'];

/** The people of the seed with no Discord, by nickname: the portal test sign-in opens their personal link. */
export const SEED_PORTAL_PEOPLE = new Map<string, IdentityId>();

/** Frostbite is in the server with the Guest role and not registered: the player of Add member in story S1. */
export const NEW_PLAYER = { id: '300000000000000009', displayName: 'Frostbite', username: 'frostbite_new' };

/**
 * A demo data set relative to `now`: ELM with members, a request waiting
 * 52 h with its card in #elm-staff, a Bear Trap with answers, a state event (SvS, answered by ELM and OAK), OAK with
 * one member who is a Diplomat, two gift codes, some activity and a user of the server who is not registered.
 */
export async function seedE2e(e: SeedEnv, now: Date): Promise<void> {
  const ago = (ms: number) => new Date(now.getTime() - ms);
  // The goal counts the UTC month of `now`: an hour ago, in the first hour of the month, would fall in the previous one.
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const thisMonth = (at: Date) => new Date(Math.max(at.getTime(), monthStart));
  const repo = new MemberRepo(e.db);
  const people = new IdentityRepo(e.db);
  // Every person of the seed is an identity made from the snowflake the fake server knows them by.
  const who = (snowflake: string) => people.forDiscord(snowflake);
  const vik = await who('200000000000000002');
  const dax = await who('200000000000000003');
  const mira = await who('200000000000000004');
  const member = async (
    id: string,
    allianceId: number,
    fid: string,
    nickname: string,
    approvedAgo: number | null,
  ) => {
    const identity = await who(id);
    await repo.submitRequest(
      identity,
      allianceId,
      lookedUp(fid, { nickname }),
      ago(approvedAgo ?? 52 * HOUR),
    );
    if (approvedAgo === null) {
      // A real card in the staff channel: Approve and Reject close it as the buttons do.
      const staff = (await e.setup.channelId('staff', allianceId)) ?? '';
      const card = await e.gw.sendMessage(staff, { content: 'card', allowedMentions: { parse: [] } });
      await repo.setReviewMessage(identity, card);
    } else await repo.approve(identity, 'R2', vik, ago(approvedAgo));
    // An approved member holds the role of the alliance, which is what lets them see its channels.
    const role = approvedAgo === null ? null : await e.setup.roleId('member', allianceId);
    e.gw.addMember(id, {
      displayName: nickname,
      username: nickname.toLowerCase(),
      ...(role !== null && { roleIds: [role] }),
    });
  };
  await member('300000000000000001', e.elm.id, '411111111', 'FrostyChief', 20 * DAY);
  await member('300000000000000002', e.elm.id, '411111112', 'IceBreaker', 2 * DAY);
  await member('300000000000000003', e.elm.id, '411111113', 'RookieRay', null);
  await member('300000000000000005', e.elm.id, '411111115', 'Snowfall', 30 * DAY);
  await member('300000000000000004', e.oak.id, '411111114', 'Permafrost', 10 * DAY);
  await e.gw.addRoles('300000000000000004', [(await e.setup.roleId('diplomat', null)) ?? '']);
  e.gw.addMember(NEW_PLAYER.id, {
    displayName: NEW_PLAYER.displayName,
    username: NEW_PLAYER.username,
    roleIds: [(await e.setup.roleId('guest', null)) ?? ''],
  });
  // The members of the portal with no Discord: Sasha (R2, with a farm), Mirek waiting, Olga rejected an hour ago.
  SEED_PORTAL_PEOPLE.clear();
  const sasha = await people.createPortal();
  await repo.submitRequest(sasha, e.elm.id, lookedUp('411111150', { nickname: 'Sasha' }), ago(10 * DAY));
  await repo.approve(sasha, 'R2', vik, ago(9 * DAY));
  await repo.addFarm(sasha, lookedUp('411111151', { nickname: 'SashaFarm' }), 5, ago(9 * DAY));
  SEED_PORTAL_PEOPLE.set('Sasha', sasha);
  const mirek = await people.createPortal();
  await repo.submitRequest(mirek, e.elm.id, lookedUp('411111152', { nickname: 'Mirek' }), ago(3 * HOUR));
  SEED_PORTAL_PEOPLE.set('Mirek', mirek);
  const olga = await people.createPortal();
  await repo.submitRequest(olga, e.elm.id, lookedUp('411111153', { nickname: 'Olga' }), ago(5 * HOUR));
  await repo.reject(olga, 'Wrong alliance', ago(HOUR));
  SEED_PORTAL_PEOPLE.set('Olga', olga);
  const channel = (await e.setup.channelId('events', e.elm.id)) ?? '';
  const [bear] = await e.db
    .insert(events)
    .values({
      allianceId: e.elm.id,
      name: 'Bear Trap 1',
      emoji: '🐻',
      recurrenceKind: 'every_n_days',
      intervalDays: 2,
      anchorAt: ago(6 * DAY),
      durationMinutes: 30,
      reminderOffsetsMin: [10],
      mentionRole: true,
      rsvpOptions: ['Going', 'Not going'],
      channelId: channel,
      createdBy: vik,
    })
    .returning();
  if (!bear) throw new Error('no event');
  const frosty = await who('300000000000000001');
  const oren = await who('300000000000000004');
  for (const days of [6, 4, 2]) {
    const [occ] = await e.db
      .insert(eventOccurrences)
      .values({ eventId: bear.id, startsAt: ago(days * DAY), status: 'done' })
      .returning();
    if (!occ) throw new Error('no occurrence');
    await e.db
      .insert(eventRsvps)
      .values({ occurrenceId: occ.id, identityId: frosty, option: 'Going', updatedAt: now });
  }
  // The next one of the recurrence (every 2 days from 6 days ago): the panel adds the dates after it.
  await e.db
    .insert(eventOccurrences)
    .values({ eventId: bear.id, startsAt: new Date(now.getTime() + 2 * DAY), status: 'scheduled' });
  // A state event: every R4/R5 opens it read-only, with the members of every alliance.
  const [svs] = await e.db
    .insert(events)
    .values({
      allianceId: null,
      name: 'SvS',
      emoji: '⚔️',
      recurrenceKind: 'every_n_days',
      intervalDays: 7,
      anchorAt: ago(3 * DAY),
      durationMinutes: 60,
      reminderOffsetsMin: [30],
      mentionRole: false,
      rsvpOptions: ['Yes', 'No'],
      channelId: (await e.setup.channelId('events', null)) ?? '',
      createdBy: vik,
    })
    .returning();
  if (!svs) throw new Error('no state event');
  const [svsDone] = await e.db
    .insert(eventOccurrences)
    .values({ eventId: svs.id, startsAt: ago(3 * DAY), status: 'done' })
    .returning();
  if (!svsDone) throw new Error('no state occurrence');
  await e.db.insert(eventRsvps).values([
    { occurrenceId: svsDone.id, identityId: frosty, option: 'Yes', updatedAt: now },
    { occurrenceId: svsDone.id, identityId: oren, option: 'Yes', updatedAt: now },
  ]);
  await e.db
    .insert(eventOccurrences)
    .values({ eventId: svs.id, startsAt: new Date(now.getTime() + 4 * DAY), status: 'scheduled' });
  // A posted event of ELM in 3 hours: the portal answers it and the announcement on Discord is redrawn.
  const joeAt = new Date(now.getTime() + 3 * HOUR);
  const [joe] = await e.db
    .insert(events)
    .values({
      allianceId: e.elm.id,
      name: 'Crazy Joe',
      emoji: '🧟',
      recurrenceKind: 'once',
      anchorAt: joeAt,
      durationMinutes: 30,
      reminderOffsetsMin: [10],
      mentionRole: true,
      rsvpOptions: ['Yes', 'No', 'Maybe'],
      channelId: channel,
      createdBy: vik,
    })
    .returning();
  if (!joe) throw new Error('no Crazy Joe');
  const [joeOcc] = await e.db
    .insert(eventOccurrences)
    .values({ eventId: joe.id, startsAt: joeAt, status: 'posted', rsvpOptions: ['Yes', 'No', 'Maybe'] })
    .returning();
  if (!joeOcc) throw new Error('no occurrence of Crazy Joe');
  const announced = await e.gw.sendMessage(
    channel,
    announcement(announcementView(toEvent(joe), toOccurrence(joeOcc), new Map())),
  );
  await e.db.update(eventOccurrences).set({ messageId: announced }).where(eq(eventOccurrences.id, joeOcc.id));
  await e.db.insert(giftCodes).values([
    { code: 'FROST2611', source: 'auto', status: 'active', firstSeenAt: ago(HOUR) },
    {
      code: 'WINTER25',
      source: 'manual',
      addedBy: dax,
      status: 'completed',
      firstSeenAt: ago(5 * DAY),
    },
  ]);
  await e.db.insert(giftCodeRedemptions).values([
    { code: 'FROST2611', fid: '411111111', status: 'success', updatedAt: ago(HOUR) },
    { code: 'FROST2611', fid: '411111112', status: 'pending', updatedAt: ago(HOUR) },
    { code: 'FROST2611', fid: '411111114', status: 'success', updatedAt: ago(HOUR) },
  ]);
  await e.db.insert(auditLog).values([
    {
      actorId: dax,
      action: 'member.approved',
      target: '<@300000000000000002>',
      details: { alliance: 'ELM', rank: 'R2' },
      allianceId: e.elm.id,
      at: ago(2 * DAY),
    },
    {
      actorId: mira,
      action: 'member.rank',
      target: '<@300000000000000004>',
      details: { from: 'R1', to: 'R2' },
      allianceId: e.oak.id,
      at: ago(DAY),
    },
    { actorId: null, action: 'giftcode.add', target: 'FROST2611', details: {}, at: ago(HOUR) },
  ]);
  // A suggestion of Vik in ELM, the #donations panel with a goal and one supporter of this month.
  {
    if (!e.suggestions || !e.actors) throw new Error('the seed needs the service of the suggestions');
    const vikMember = await e.gw.getMember(PERSONAS.vik.id);
    if (!vikMember) throw new Error('no Vik');
    await e.suggestions.create(
      await e.actors.fromMember(vikMember),
      { title: 'More bear traps', description: 'Twice a day, please', anonymous: false },
      ago(2 * DAY),
    );
  }
  await e.db
    .insert(donationsPanel)
    .values({
      id: 1,
      description: 'Keep **ELM** running',
      monthlyCosts: 'VPS 10 EUR',
      links: [{ label: 'Ko-fi', url: 'https://ko-fi.com/example' }],
      monthlyGoal: '50.00',
      goalCurrency: 'EUR',
      coffeePrice: '3.00',
    })
    .onConflictDoUpdate({
      target: donationsPanel.id,
      set: {
        links: [{ label: 'Ko-fi', url: 'https://ko-fi.com/example' }],
        monthlyGoal: '50.00',
        goalCurrency: 'EUR',
      },
    });
  await e.db.insert(donations).values({
    messageId: 'e2e-frosty',
    kofiTransactionId: 'e2e-frosty',
    type: 'Donation',
    isPublic: true,
    fromName: 'Frosty',
    message: 'Keep it burning',
    amount: '6.00',
    currency: 'EUR',
    kofiAt: thisMonth(ago(HOUR)),
    announcedAt: thisMonth(ago(HOUR)),
    discordMessageId: 'e2e-announcement',
  });
  // The AI: the spending of the translations this month (AI usage) and a few requests of the last hours.
  const vikId = await who(PERSONAS.vik.id);
  const daxId = await who(PERSONAS.dax.id);
  await e.db.insert(aiUsage).values({
    month: new Date(monthStart).toISOString().slice(0, 10),
    feature: 'translate',
    inputTokens: 1_200_000,
    outputTokens: 300_000,
    costUsd: 0.42,
  });
  const translation = (
    at: Date,
    identityId: IdentityId,
    over: Partial<typeof aiCalls.$inferInsert> = {},
  ): typeof aiCalls.$inferInsert => ({
    at,
    feature: 'translate',
    model: 'claude-haiku-5-5',
    effort: 'low',
    identityId,
    outcome: 'ok',
    inputTokens: 900,
    outputTokens: 120,
    costUsd: 0.00015,
    durationMs: 650,
    details: { mode: 'portal', source: 'Spanish', target: 'English', cached: false },
    ...over,
  });
  await e.db.insert(aiCalls).values([
    translation(thisMonth(ago(2 * HOUR)), vikId),
    translation(thisMonth(ago(3 * HOUR)), daxId, {
      details: { mode: 'menu', source: 'Russian', target: 'English', cached: false },
    }),
    translation(thisMonth(ago(4 * HOUR)), daxId, {
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      durationMs: null,
      details: { mode: 'menu', source: 'Spanish', target: 'English', cached: true },
    }),
    translation(thisMonth(ago(5 * HOUR)), vikId, {
      outcome: 'refused',
      inputTokens: 600,
      outputTokens: 0,
      costUsd: 0.00006,
      durationMs: 900,
      details: { mode: 'menu', source: null, target: 'English', cached: false },
    }),
  ]);
  await seedChat(e);
}

const channelNamed = (e: SeedEnv, name: string): string => {
  for (const c of e.gw.channels.values()) if (c.name === name) return c.id;
  throw new Error(`the server has no channel ${name}`);
};

/** The root Admin links #elm-chat and #general (Vik has written in the first, the bot has posted a card in the second) and the forums of the stories. */
async function seedChat(e: SeedEnv): Promise<void> {
  const { bridge, actors, cdn } = e;
  if (!bridge || !actors || !cdn) return;
  const vik = PERSONAS.vik.id;
  const chat = channelNamed(e, 'elm-chat');
  const general = channelNamed(e, 'general');
  e.gw.addChatMessage(chat, vik, 'Welcome to the chat, Sasha!');
  const png = pngWithText();
  const url = 'https://cdn.discordapp.com/attachments/1/1/frost-map.png';
  cdn.put(url, png, 'image/png');
  e.gw.addChatMessage(chat, vik, 'The map for tonight', {
    chat: {
      attachments: [
        {
          id: '1100000000000000001',
          name: 'frost-map.png',
          size: png.byteLength,
          contentType: 'image/png',
          width: 1,
          height: 1,
          url,
          description: 'The map of the rally for tonight',
        },
      ],
      embeds: [],
      reactions: [],
      mentions: [],
    },
  });
  e.gw.addChatMessage(general, e.gw.botUserId, '', {
    chat: {
      attachments: [],
      embeds: [
        {
          title: 'Bear Trap in 10 minutes',
          description: 'Get ready at the trap.',
          url: null,
          color: null,
          fields: [{ name: 'Where', value: 'Frost Valley', inline: true }],
          footer: null,
          imageAttachment: null,
        },
      ],
      reactions: [],
      mentions: [],
    },
  });
  const member = await e.gw.getMember(PERSONAS.root.id);
  if (!member) throw new Error('the server has no root');
  const root = await actors.fromMember(member);
  await bridge.links.link(root, chat);
  await bridge.links.link(root, general);
  await seedForums(e, root);
}

/** What the bot needs in a forum of the seed: to see it, make its webhook, join and open its posts. */
const BOT_IN_FORUM =
  P.ViewChannel | P.ReadMessageHistory | P.ManageWebhooks | P.SendMessagesInThreads | P.ManageThreads;
const WRITE = P.SendMessages | P.SendMessagesInThreads;

/** The overwrites of a category where nobody writes but the bot: a forum the members read. */
function readOnly(overwrites: readonly ResolvedOverwrite[], everyoneId: string): ResolvedOverwrite[] {
  const everyone = overwrites.find((o) => o.id === everyoneId);
  return [
    {
      id: everyoneId,
      type: 'role',
      allow: (everyone?.allow ?? 0n) & ~WRITE,
      deny: (everyone?.deny ?? 0n) | WRITE,
    },
    ...overwrites
      .filter((o) => o.id !== everyoneId && o.id !== 'bot-role')
      .map((o) => ({ ...o, allow: o.allow & ~WRITE, deny: o.deny | WRITE })),
    { id: 'bot-role', type: 'role', allow: BOT_IN_FORUM, deny: 0n },
  ];
}

/** The overwrites of a category where a role also answers in the posts. */
function answerable(overwrites: readonly ResolvedOverwrite[], roleId: string): ResolvedOverwrite[] {
  const own = overwrites.find((o) => o.id === roleId);
  const can = P.ViewChannel | P.ReadMessageHistory | P.SendMessagesInThreads;
  return [
    ...overwrites.filter((o) => o.id !== roleId && o.id !== 'bot-role'),
    { id: roleId, type: 'role', allow: (own?.allow ?? 0n) | can, deny: (own?.deny ?? 0n) & ~can },
    { id: 'bot-role', type: 'role', allow: BOT_IN_FORUM, deny: 0n },
  ];
}

/** The overwrites of a category where a role also makes posts, with images, and the R4 manage them. */
function postable(
  overwrites: readonly ResolvedOverwrite[],
  roleId: string,
  r4Id: string,
): ResolvedOverwrite[] {
  const own = overwrites.find((o) => o.id === roleId);
  const can = P.ViewChannel | P.ReadMessageHistory | P.SendMessages | P.SendMessagesInThreads | P.AttachFiles;
  return [
    ...overwrites.filter((o) => o.id !== roleId && o.id !== r4Id && o.id !== 'bot-role'),
    { id: roleId, type: 'role', allow: (own?.allow ?? 0n) | can, deny: (own?.deny ?? 0n) & ~can },
    { id: r4Id, type: 'role', allow: P.ManageThreads | P.ManageMessages, deny: 0n },
    { id: 'bot-role', type: 'role', allow: BOT_IN_FORUM, deny: 0n },
  ];
}

/**
 * The forums of the stories, in 📢 COMMUNITY, linked by root: #guides (the members read: a pinned post, a post of
 * heroes, an archived post of three messages), #help (the members of ELM make posts and answer, the R4 moderate) and #screenshots (a media channel with
 * a picture). The channels stay between two stories (only their posts go at a reset): they are made once.
 */
async function seedForums(e: SeedEnv, root: Actor): Promise<void> {
  const { bridge, cdn } = e;
  if (!bridge || !cdn) return;
  const communityId = (await e.setup.categoryId('community', null)) ?? '';
  const community = e.gw.channels.get(communityId);
  if (!community) throw new Error('the server has no 📢 COMMUNITY');
  const member = (await e.setup.roleId('member', e.elm.id)) ?? '';
  const r4 = (await e.setup.roleId('r4', e.elm.id)) ?? '';
  const forum = async (name: string, overwrites: ResolvedOverwrite[]) => {
    for (const c of e.gw.channels.values()) if (c.name === name && c.type === 'forum') return c.id;
    return e.gw.createChannel({ name, type: 'forum', parentId: communityId, overwrites });
  };
  const vik = PERSONAS.vik.id;

  const guides = await forum('guides', readOnly(community.overwrites, e.gw.everyoneRoleId));
  const tags = new Map(
    (
      await e.gw.setForumTags(guides, [
        { name: 'Events', moderated: false },
        { name: 'Heroes', moderated: false },
      ])
    ).map((t) => [t.name, t.id]),
  );
  e.gw.forumSettings.set(guides, {
    guidelines: 'The guides of the alliance. Questions go in **#general**.',
    emojis: { [tags.get('Events') ?? '']: '🐻' },
  });
  // The oldest first: the order of activity of the stories is Hero Skill List, then Battle Mechanics.
  const battle = e.gw.addForumPost(guides, {
    ownerId: vik,
    title: 'Battle Mechanics',
    content: 'How a battle works.',
  });
  e.gw.addChatMessage(battle, vik, 'Troops first.');
  e.gw.addChatMessage(battle, vik, 'Then heroes.');
  e.gw.archivePost(battle);
  e.gw.addForumPost(guides, {
    ownerId: vik,
    title: 'Hero Skill List',
    content: 'The skills of every hero.',
    tagIds: [tags.get('Heroes') ?? ''],
  });
  const bear = e.gw.addForumPost(guides, {
    ownerId: vik,
    title: 'Bear Trap',
    content: 'Rally at the trap at 20:00.',
    tagIds: [tags.get('Events') ?? ''],
    pinned: true,
  });
  e.gw.addChatMessage(bear, vik, 'Bring your best heroes.');

  const help = await forum('help', postable(community.overwrites, member, r4));
  // The channel outlives a reset: its overwrites are set again so that they always hold.
  await e.gw.setOverwrites(help, postable(community.overwrites, member, r4));
  e.gw.addForumPost(help, {
    ownerId: '300000000000000001',
    title: 'Joining a rally',
    content: 'Where is the button?',
  });

  const shots = await forum('screenshots', answerable(community.overwrites, member));
  e.gw.media.add(shots);
  const png = pngWithText();
  const url = 'https://cdn.discordapp.com/attachments/2/1100000000000000002/trap-map.png';
  cdn.put(url, png, 'image/png');
  e.gw.addForumPost(shots, {
    ownerId: vik,
    title: 'Trap map',
    content: 'The map of the trap',
    chat: {
      attachments: [
        {
          id: '1100000000000000002',
          name: 'trap-map.png',
          size: png.byteLength,
          contentType: 'image/png',
          width: 1,
          height: 1,
          url,
          description: 'The map of the trap',
        },
      ],
      embeds: [],
      reactions: [],
      mentions: [],
    },
  });

  for (const id of [guides, help, shots]) await bridge.links.link(root, id);
  await bridge.links.idle();
}

/**
 * Back to the seed between two stories that change it (POST /auth/test/reset): the rows of the seed go and come back,
 * the users of the seed come back to the server with their roles, the alliances, the server structure and the staff
 * sessions stay.
 */
export async function resetE2e(e: SeedEnv, now: Date): Promise<void> {
  // The chat first: the channels linked by a story go (with their messages), and so do the messages of the fake server.
  if (e.bridge && e.actors) {
    const member = await e.gw.getMember(PERSONAS.root.id);
    if (member) {
      const root = await e.actors.fromMember(member);
      for (const row of await e.db.select().from(portalChannels))
        await e.bridge.links.unlink(root, row.channelId);
    }
    const chatIds = new Set(CHAT_CHANNELS.map((name) => channelNamed(e, name)));
    for (const [id, m] of [...e.gw.messages])
      if (chatIds.has(m.channelId) || m.webhookId !== undefined) {
        e.gw.messages.delete(id);
        e.gw.webhookFiles.delete(id);
      }
    await e.db.delete(portalChannels);
  }
  // The tickets and the suggestions: the channels of the tickets, the posts of the forum with their messages and the
  // webhooks of the fake server on them (it keeps 15 per channel, and every story that opens a suggestion makes one).
  const ticketsCategory = await e.setup.categoryId('tickets', null);
  const forumId = await e.setup.channelId('suggestions', null);
  const gone = new Set<string>([...e.gw.posts.keys()]);
  for (const c of [...e.gw.channels.values()])
    if (ticketsCategory !== null && c.parentId === ticketsCategory) {
      gone.add(c.id);
      e.gw.channels.delete(c.id);
    }
  if (forumId !== null) gone.add(forumId);
  for (const id of [...e.gw.posts.keys()]) e.gw.posts.delete(id);
  for (const [id, m] of [...e.gw.messages]) if (gone.has(m.channelId)) e.gw.messages.delete(id);
  for (const [id, w] of [...e.gw.webhooks]) if (gone.has(w.channelId)) e.gw.webhooks.delete(id);
  // The participants go with their tickets (cascade); the authors point at the people without cascade.
  await e.db.delete(ticketParticipants);
  await e.db.delete(tickets);
  await e.db.delete(suggestions);
  await e.db.delete(donations);
  await e.db.delete(donationsPanel);
  await e.db.delete(members);
  // What the bridge kept in memory (places, people of the tickets, failed links) must not outlive the rows: read again
  // now that the tickets and the channels are gone.
  if (e.bridge) await forgetBridge(e.bridge);
  await e.db.delete(events);
  await e.db.delete(giftCodes);
  await e.db.delete(auditLog);
  await e.db.delete(interactionSessions);
  // The queue of the gift codes (running again) and the jobs of the events made by a story go with them.
  await e.db.delete(jobs);
  await e.db.delete(giftCodeQueue);
  // The personal links point at the staff member that made them (no cascade): they go before the people.
  await e.db.delete(loginLinks);
  // A silence points at the staff member that gave it (no cascade): it goes before the people.
  await e.db.delete(portalSilences);
  // What a story may write that points at the people without cascade (a translation, its hourly counter, a temp channel).
  await e.db.delete(translations);
  await e.db.delete(translationRequests);
  await e.db.delete(tempChannels);
  // The people go last, every row that points at them is gone; the seed makes them again.
  // The AI: its rows point at the people without cascade; the settings a story saved go too.
  await e.db.delete(aiCalls);
  await e.db.delete(aiUsage);
  await e.db.delete(aiSettings);
  await e.db.delete(identities);
  await seedPeople(e.db);
  await seedE2e(e, now);
}

/**
 * The memory of the bridge after its rows are gone. `failedAt` is private and only the tests need it emptied (a story
 * must not wait for the retry of a link that failed in the one before), so it is reached with a cast. The name is
 * not checked by the compiler: a rename would throw at the first reset, which every story runs.
 */
async function forgetBridge(bridge: BridgeServices): Promise<void> {
  await bridge.linked.refresh();
  (bridge.links as unknown as { failedAt: Map<string, number> }).failedAt.clear();
}
