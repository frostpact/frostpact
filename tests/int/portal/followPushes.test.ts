import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { forumEnv } from '../helpers/forumEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

let current: { settle: () => Promise<void>; closeStreams: () => Promise<void> } | null = null;
afterEach(async () => {
  await current?.closeStreams();
  await current?.settle();
  current = null;
});

/**
 * #town linked with "Bear Trap" by Vik (the members of ELM make posts); Sasha and Olga (R2 of ELM, no Discord) have a
 * phone subscribed. A minute passes.
 */
async function setup() {
  const e = await forumEnv(db, { messagesPerTenSeconds: 100 }, { pushes: true });
  const town = await e.makeForum('town', { posts: true });
  const bear = e.post(town.id, 'Bear Trap', { content: 'Rally' });
  await e.linkForum(town.id);
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const olga = await e.approved('olga', 'R2', '411111121');
  await e.subscribeFor(sasha.id, 'sasha');
  await e.subscribeFor(olga.id, 'olga');
  const cookie = await e.portalCookie(sasha.id);
  const olgaCookie = await e.portalCookie(olga.id);
  await e.settle();
  e.pushSender.clear();
  e.clock.now = new Date(e.clock.now.getTime() + 60_000);
  /** Vik writes in a post on Discord. */
  const say = async (postId: string, content: string) => {
    const id = e.gw.addChatMessage(postId, PERSONAS.vik.id, content);
    await e.bridge.inbox.created(e.gw.chatOf(id));
    await e.settle();
  };
  /** Vik makes a post on Discord, and the bot hears it. */
  const vikPost = async (title: string) => {
    const info = await e.gw.getPost(e.post(town.id, title, { content: 'Read this' }));
    if (!info) throw new Error('no post');
    await e.bridge.forumSync.created(info);
    await e.settle();
    return info.id;
  };
  const to = (name: string) =>
    e.pushSender.sent.filter((s) => s.endpoint.endsWith(`/${name}`)).map((s) => s.payload);
  const r = { ...e, town, bear, sasha, olga, cookie, olgaCookie, say, vikPost, to };
  current = r;
  return r;
}

describe('the pushes of who follows', () => {
  it('pushes every new message of a followed post, with the forum and the post in the title', async () => {
    const e = await setup();
    await e.bridge.repo.follows.set(e.sasha.id, e.bear, true);
    await e.say(e.bear, 'Bring your heroes');
    expect(e.to('sasha')).toEqual([
      {
        type: 'follow',
        title: '#town · Bear Trap',
        body: 'Vik: Bring your heroes',
        url: `/portal/chat/forum/${e.town.id}/${e.bear}`,
      },
    ]);
    expect(e.to('olga')).toEqual([]);
  });

  it('pushes a new post of a followed forum to who follows it, and not the answers in the post', async () => {
    const e = await setup();
    await e.bridge.repo.follows.set(e.olga.id, e.town.id, true);
    const hero = await e.vikPost('Hero Skill List');
    expect(e.to('olga')).toEqual([
      {
        type: 'follow',
        title: '#town · New post',
        body: 'Hero Skill List · Vik',
        url: `/portal/chat/forum/${e.town.id}/${hero}`,
      },
    ]);
    await e.say(hero, 'And this');
    expect(e.to('olga')).toHaveLength(1);
  });

  it('pushes a post made from the portal to who follows the forum, never to its author', async () => {
    const e = await setup();
    await e.bridge.repo.follows.set(e.olga.id, e.town.id, true);
    await e.bridge.repo.follows.set(e.sasha.id, e.town.id, true);
    const made = await e.portalSend(
      'POST',
      `/api/portal/forums/${e.town.id}/posts`,
      { title: 'Crazy Joe', tags: [], content: 'Joe comes at 18:00' },
      e.cookie,
    );
    expect(made.status).toBe(201);
    await e.settle();
    expect(e.to('olga').map((p) => [p.title, p.body])).toEqual([['#town · New post', 'Crazy Joe · Sasha']]);
    expect(e.to('sasha')).toEqual([]);
  });

  it('leaves out the author, who is mentioned (the mention push is theirs), and who muted the post or the forum', async () => {
    const e = await setup();
    await e.bridge.repo.follows.set(e.sasha.id, e.bear, true);
    await e.say(e.bear, 'See you there, @Sasha');
    expect(e.to('sasha').map((p) => p.type)).toEqual(['mention']);
    e.pushSender.clear();
    const send = await e.portalSend(
      'POST',
      `/api/portal/channels/${e.bear}/messages`,
      { content: 'I will be there' },
      e.cookie,
    );
    expect(send.status).toBe(201);
    await e.bridge.outbox.idle();
    await e.settle();
    expect(e.to('sasha')).toEqual([]);
    await e.bridge.repo.setMuted(e.sasha.id, e.bear, true);
    await e.say(e.bear, 'Muted post');
    expect(e.to('sasha')).toEqual([]);
    await e.bridge.repo.setMuted(e.sasha.id, e.bear, false);
    await e.bridge.repo.setMuted(e.sasha.id, e.town.id, true);
    await e.say(e.bear, 'Muted forum');
    expect(e.to('sasha')).toEqual([]);
  });

  it('pushes nothing for a post the reading of the forums links later: it is not new news', async () => {
    const e = await setup();
    await e.bridge.repo.follows.set(e.olga.id, e.town.id, true);
    e.post(e.town.id, 'Missed by the event', { content: 'Old' });
    e.clock.now = new Date(e.clock.now.getTime() + 60_000);
    await e.bridge.forumSync.sync('recent');
    await e.settle();
    expect(e.to('olga')).toEqual([]);
  });
});
