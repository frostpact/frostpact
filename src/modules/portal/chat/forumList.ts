import type { UnreadCount } from '../../bridge/repo.ts';

/** The counts of a forum in the Chat: the unread messages and the mentions of its posts, and the newest message of all. */
export function sumCounts(counts: Iterable<UnreadCount | undefined>): UnreadCount {
  let unread = 0;
  let mentions = 0;
  let lastId: number | null = null;
  for (const c of counts) {
    if (c === undefined) continue;
    unread += c.unread;
    mentions += c.mentions;
    if (c.lastId !== null && (lastId === null || c.lastId > lastId)) lastId = c.lastId;
  }
  return { unread, mentions, lastId };
}
