import { cutText } from '../../../core/text.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import { isForumPost } from '../../bridge/kinds.ts';
import { serverText } from '../i18n/index.ts';
import { maskUuids, pushBody } from './excerpt.ts';
import {
  MENTION_FRESH_MS,
  MENTION_TTL_S,
  beforeLink,
  mutedIn,
  seesNow,
  type MentionDeps,
} from './mentions.ts';
import { pushPlace } from './places.ts';
import { PUSH_BODY_MAX, PUSH_TITLE_MAX } from './sender.ts';

/** The messages already seen, the newest kept: a message published twice pushes once. */
const REMEMBERED = 1000;

/**
 * The pushes of who follows: every new message of a followed post, and every new post of a followed forum (its first
 * message, fresh). Never to the author, to who is mentioned (the mention push is theirs), to who muted the post or its
 * forum, to who has the post on screen, or to who does not see it now. The pushes of one post share a topic: a phone
 * that was off gets the newest one.
 */
export class FollowPushes {
  private readonly d: MentionDeps;
  private readonly seen = new Set<number>();

  constructor(d: MentionDeps) {
    this.d = d;
  }

  /** A message everyone of a post of a linked forum sees now (`sent`) may push; the rest never does. */
  start(): () => void {
    return this.d.live.subscribe((event) => {
      if (event.kind !== 'chat' || event.type !== 'message' || event.onlyFor !== null) return;
      if (!this.d.push.enabled) return;
      const place = this.d.chat.bridge.linked.place(event.channelId);
      if (place === null || !isForumPost(place)) return;
      this.d.push.later(() => this.handle(event.messageId));
    });
  }

  async handle(messageId: number): Promise<void> {
    if (this.seen.has(messageId)) return;
    this.remember(messageId);
    const { bridge, names } = this.d.chat;
    const row = await bridge.repo.message(messageId);
    const now = this.d.now();
    if (!row || row.status !== 'sent' || now.getTime() - row.createdAt.getTime() > MENTION_FRESH_MS) return;
    const link = await bridge.repo.channel(row.channelId);
    if (!link || !isForumPost(link) || beforeLink(row, link)) return;
    // The first message of a post has the id of the post: a new post, for who follows its forum.
    const newPost = row.discordMessageId === row.channelId;
    const mentioned = new Set(row.mentionedIdentityIds);
    const candidates = (await bridge.repo.follows.followers(newPost ? link.parentId : row.channelId)).filter(
      (id) => id !== row.authorIdentityId && !mentioned.has(id),
    );
    if (candidates.length === 0) return;
    const [view, refs, muted] = await Promise.all([
      this.d.gateway().permissionView(),
      this.d.allianceRoles(),
      mutedIn(bridge.deps.db, [row.channelId, link.parentId], candidates),
    ]);
    const people: IdentityId[] = [];
    for (const id of candidates) {
      if (muted.has(id) || this.d.watching.watching(id, row.channelId, now.getTime())) continue;
      if (await seesNow(this.d, id, view, refs, row.channelId)) people.push(id);
    }
    if (people.length === 0) return;
    const place = await pushPlace(bridge.deps.db, link, view);
    if (place?.kind !== 'forum') return;
    const { authors, names: found } = await names.of([row], view);
    const author = authors.get(row.id)?.name ?? null;
    await this.d.push.toPeople(
      people,
      'follow',
      (lang) => {
        const name = author ?? serverText(lang, 'push.someone');
        const title = newPost
          ? serverText(lang, 'push.newPost.title', { forum: place.forum })
          : serverText(lang, 'push.follow.title', { forum: place.forum, post: place.post });
        const body = newPost
          ? serverText(lang, 'push.newPost.body', { post: place.post, name })
          : serverText(lang, 'push.follow.body', { name, text: pushBody(link.kind, row, found, lang) });
        return {
          type: 'follow',
          // The names of the author and of the post: no uuid either.
          title: cutText(maskUuids(title), PUSH_TITLE_MAX),
          body: cutText(maskUuids(body), PUSH_BODY_MAX),
          url: place.url,
        };
      },
      { ttlSeconds: MENTION_TTL_S, urgency: 'normal', topic: `p${row.channelId}` },
    );
  }

  private remember(id: number): void {
    this.seen.add(id);
    if (this.seen.size <= REMEMBERED) return;
    const oldest = this.seen.values().next().value;
    if (oldest !== undefined) this.seen.delete(oldest);
  }
}
