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

/** #guides linked with "Bear Trap", whose history mentions Sasha; Sasha has a phone subscribed. A minute passes. */
async function setup() {
  const e = await forumEnv(db, { messagesPerTenSeconds: 100 }, { pushes: true });
  const guides = await e.makeForum('guides');
  const sasha = await e.approved('sasha', 'R2', '411111120');
  await e.subscribeFor(sasha.id, 'sasha');
  const cookie = await e.portalCookie(sasha.id);
  const bear = e.post(guides.id, 'Bear Trap', { content: 'Rally, @Sasha' });
  await e.linkForum(guides.id);
  await e.settle();
  e.clock.now = new Date(e.clock.now.getTime() + 60_000);
  const say = async (content: string) => {
    const id = e.gw.addChatMessage(bear, PERSONAS.vik.id, content);
    await e.bridge.inbox.created(e.gw.chatOf(id));
    await e.settle();
  };
  const r = { ...e, guides, sasha, cookie, bear, say };
  current = r;
  return r;
}

describe('the pushes of the mentions in the posts of a forum', () => {
  it('pushes nothing for the history a link loads, then a mention with the forum and the post in the title', async () => {
    const e = await setup();
    expect(e.pushSender.sent).toEqual([]);
    await e.say('See you there, @Sasha');
    expect(e.pushSender.sent.map((s) => s.payload)).toEqual([
      {
        type: 'mention',
        title: 'Vik mentioned you in #guides · Bear Trap',
        body: 'See you there, @Sasha',
        url: `/portal/chat/forum/${e.guides.id}/${e.bear}`,
      },
    ]);
  });

  it('pushes nothing for the posts of a muted forum', async () => {
    const e = await setup();
    const mute = await e.portalSend(
      'PUT',
      `/api/portal/channels/${e.guides.id}/mute`,
      { muted: true },
      e.cookie,
    );
    expect(mute.status).toBe(204);
    await e.say('Muted, @Sasha');
    expect(e.pushSender.sent).toEqual([]);
  });

  it('pushes the mention of the first message of a post made just now', async () => {
    const e = await setup();
    const hero = e.post(e.guides.id, 'Hero Skill List', { content: 'Read this, @Sasha' });
    const info = await e.gw.getPost(hero);
    if (!info) throw new Error('no post');
    await e.bridge.forumSync.created(info);
    await e.settle();
    expect(e.pushSender.sent.map((s) => s.payload.title)).toEqual([
      'Vik mentioned you in #guides · Hero Skill List',
    ]);
  });
});
