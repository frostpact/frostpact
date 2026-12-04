import type { PortalChannelRow } from './repo.ts';

/** What the kind of a place depends on: the same for a row of portal_channels and a place in memory. */
type Kinded = { kind: PortalChannelRow['kind']; parentId: string | null };

/** A thread: a post of #suggestions or of a linked forum. It has the permissions and the webhook of its forum. */
export function isThread<T extends Kinded>(row: T): row is T & { parentId: string } {
  return row.parentId !== null;
}

/** The row of a forum (#suggestions or a linked one): it holds the webhook its posts share, and has no messages. */
export function isForumRow(row: Kinded): boolean {
  return row.parentId === null && (row.kind === 'suggestion' || row.kind === 'forum');
}

/** A place an Admin linked from the panel: a channel of the chat or a forum, never one of its posts. */
export function isAdminLinked(row: Kinded): boolean {
  return row.parentId === null && (row.kind === 'linked' || row.kind === 'forum');
}

/** A post of a forum an Admin linked (a thread of #suggestions is not one). */
export function isForumPost<T extends Kinded>(row: T): row is T & { kind: 'forum'; parentId: string } {
  return row.kind === 'forum' && row.parentId !== null;
}
