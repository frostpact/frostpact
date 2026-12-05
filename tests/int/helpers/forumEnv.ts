import { PermissionFlagsBits as P } from 'discord.js';
import type { Db } from '../../../src/core/db/client.ts';
import type { ResolvedOverwrite } from '../../../src/core/gateway/types.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { PERSONAS } from './adminEnv.ts';
import { chatEnv } from './chatEnv.ts';

const READ = P.ViewChannel | P.ReadMessageHistory;
/** What the bot has in a forum: it sees it, makes its webhook, joins and opens its posts. */
const BOT = READ | P.ManageWebhooks | P.SendMessagesInThreads | P.ManageThreads;

/**
 * chatEnv with forums made on the fake server in 📢 COMMUNITY, posts written on Discord by Vik and the link of a forum
 * by root. The clock of the fake server is the clock of the bot.
 */
export async function forumEnv(
  db: Db,
  over: Parameters<typeof chatEnv>[1] = {},
  opts: Parameters<typeof chatEnv>[2] = {},
) {
  const e = await chatEnv(db, over, opts);
  e.gw.now = () => e.clock.now;
  const community = (await e.setup.categoryId('community', null)) ?? '';
  const member = await e.role('member', e.elm.id);
  const r4 = await e.role('r4', e.elm.id);
  /**
   * A forum only the members of ELM see (and the Admins). `replies`: they write in its posts; `posts`: they also create
   * posts, with images; `moderators`: the R4 of ELM manage its posts and messages. `media`: a media channel. Its tags: Events and
   * Heroes.
   */
  const makeForum = async (
    name: string,
    o: { replies?: boolean; media?: boolean; posts?: boolean; moderators?: boolean } = {},
  ) => {
    const writes = o.posts
      ? P.SendMessages | P.SendMessagesInThreads | P.AttachFiles
      : o.replies
        ? P.SendMessagesInThreads
        : 0n;
    const overwrites: ResolvedOverwrite[] = [
      { id: e.gw.everyoneRoleId, type: 'role', allow: 0n, deny: P.ViewChannel },
      { id: 'bot-role', type: 'role', allow: BOT, deny: 0n },
      {
        id: member,
        type: 'role',
        allow: READ | writes,
        deny: (P.SendMessages | P.SendMessagesInThreads) & ~writes,
      },
      ...(o.moderators
        ? [{ id: r4, type: 'role' as const, allow: READ | P.ManageThreads | P.ManageMessages, deny: 0n }]
        : []),
    ];
    const id = await e.gw.createChannel({ name, type: 'forum', parentId: community, overwrites });
    if (o.media) e.gw.media.add(id);
    const tags = await e.gw.setForumTags(id, [
      { name: 'Events', moderated: false },
      { name: 'Heroes', moderated: false },
    ]);
    return { id, tags: new Map(tags.map((t) => [t.name, t.id])) };
  };
  const root = async (): Promise<Actor> => {
    const info = await e.gw.getMember(PERSONAS.root.id);
    if (!info) throw new Error('no root');
    return e.actors.fromMember(info);
  };
  /** Root links the forum from the panel, and the posts load. */
  const linkForum = async (forumId: string) => {
    const result = await e.bridge.links.link(await root(), forumId);
    await e.bridge.links.idle();
    return result;
  };
  /** Vik makes a post on Discord. */
  const post = (
    forumId: string,
    title: string,
    o: Omit<Parameters<typeof e.gw.addForumPost>[1], 'ownerId' | 'title'> = {},
  ) => e.gw.addForumPost(forumId, { ownerId: PERSONAS.vik.id, title, ...o });
  return { ...e, makeForum, root, linkForum, post };
}
