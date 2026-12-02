import type { InfiniteData } from '@tanstack/react-query';
import type {
  ChatDeleteEvent,
  ChatMessageEvent,
  ChatReactionEvent,
  PortalMessage,
  PortalMessagePage,
  PortalNames,
} from '@api/portal';

/** A page of the messages route; the cache of a channel is `InfiniteData<ChatPage, string | null>`, the first page the newest. */
export type ChatPage = PortalMessagePage;
export type ChatData = InfiniteData<ChatPage, string | null>;

/** Ids of the rows are numbers as text: longer is bigger, then compare the digits. */
function compareIds(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

/** The bigger of two row ids (a replayed event can carry an older one). */
export function laterId(a: string | null, b: string): string {
  return a === null || compareIds(b, a) > 0 ? b : a;
}

/** A sent message is for everyone; one still sending or failed only for its author. */
export function isVisibleTo(message: PortalMessage, meId: string): boolean {
  return message.status === 'sent' || message.author.id === meId;
}

function mergeNames(a: PortalNames, b: PortalNames): PortalNames {
  return {
    users: { ...a.users, ...b.users },
    roles: { ...a.roles, ...b.roles },
    channels: { ...a.channels, ...b.channels },
  };
}

function withMessage(old: ChatData, holder: number, event: ChatMessageEvent): ChatData {
  // The answer of the POST (or of a Retry) and the stream are two connections with no order: a message already `sent`
  // never goes back to `sending`. `failed` to `sending` is the Retry and stays allowed.
  const present = old.pages[holder]?.messages.find((m) => m.id === event.message.id);
  if (present?.status === 'sent' && event.message.status === 'sending') return old;
  return {
    ...old,
    pages: old.pages.map((page, i) =>
      i !== holder
        ? page
        : {
            ...page,
            names: mergeNames(page.names, event.names),
            messages: page.messages.map((m) => (m.id === event.message.id ? event.message : m)),
          },
    ),
  };
}

const holderOf = (old: ChatData, id: string) =>
  old.pages.findIndex((p) => p.messages.some((m) => m.id === id));

/**
 * An edited message: replaced where it is, never added. One that is not loaded stays out of the cache, or the next
 * page would skip the messages between it and the loaded ones.
 */
export function replaceMessage(
  old: ChatData | undefined,
  event: ChatMessageEvent,
  meId: string,
): ChatData | undefined {
  if (!old || !isVisibleTo(event.message, meId)) return old;
  const holder = holderOf(old, event.message.id);
  return holder === -1 ? old : withMessage(old, holder, event);
}

/**
 * A new or changed message into the cache: the same id is replaced wherever it is (a sending one becomes sent); a
 * new one goes in id order in the newest page, but only when it is newer than the oldest message of that page or
 * nothing older exists (the last page says `hasMore: false`). An older one that is not loaded stays out. Nothing
 * loaded yet stays unloaded, and a message the person must not see is ignored.
 */
export function upsertMessage(
  old: ChatData | undefined,
  event: ChatMessageEvent,
  meId: string,
): ChatData | undefined {
  if (!old || !isVisibleTo(event.message, meId)) return old;
  const { message } = event;
  const holder = holderOf(old, message.id);
  if (holder !== -1) return withMessage(old, holder, event);
  const first = old.pages[0];
  if (!first) return old;
  const oldest = first.messages[0];
  const reachesBack = old.pages.at(-1)?.hasMore === false;
  if (oldest !== undefined && compareIds(message.id, oldest.id) < 0 && !reachesBack) return old;
  const messages = [...first.messages, message].sort((a, b) => compareIds(a.id, b.id));
  return {
    ...old,
    pages: [{ ...first, names: mergeNames(first.names, event.names), messages }, ...old.pages.slice(1)],
  };
}

/** How long a message deleted by the stream stays deleted for a late answer of its POST. */
const DELETED_FOR_MS = 60_000;
/** The ids the stream deleted, with when. */
const deletedAt = new Map<string, number>();

/** The stream deleted this message: the answer of the POST that made it, when it comes later, does not bring it back. */
export function noteDeleted(id: string, now = Date.now()): void {
  for (const [known, at] of deletedAt) if (now - at > DELETED_FOR_MS) deletedAt.delete(known);
  deletedAt.set(id, now);
}

/** Forgets every delete (the tests). */
export function forgetDeleted(): void {
  deletedAt.clear();
}

/**
 * The answer of the POST that made a message: it goes in only when the stream has not brought the message yet, nor
 * deleted it a moment ago. The stream and the answer are two connections with no order, and what the stream said is
 * never older than the answer (a `sent` or `failed` that came first must not go back to `sending`).
 */
export function addMessage(
  old: ChatData | undefined,
  event: ChatMessageEvent,
  meId: string,
  now = Date.now(),
): ChatData | undefined {
  if (old && holderOf(old, event.message.id) !== -1) return old;
  const at = deletedAt.get(event.message.id);
  if (at !== undefined && now - at <= DELETED_FOR_MS) return old;
  return upsertMessage(old, event, meId);
}

export function removeMessage(old: ChatData | undefined, event: ChatDeleteEvent): ChatData | undefined {
  if (!old) return old;
  return {
    ...old,
    pages: old.pages.map((p) => ({ ...p, messages: p.messages.filter((m) => m.id !== event.id) })),
  };
}

export function setReactions(old: ChatData | undefined, event: ChatReactionEvent): ChatData | undefined {
  if (!old) return old;
  return {
    ...old,
    pages: old.pages.map((p) => ({
      ...p,
      messages: p.messages.map((m) => (m.id === event.id ? { ...m, reactions: event.reactions } : m)),
    })),
  };
}

/** The messages of every page from the oldest, and the names of all of them. */
export function flatten(data: ChatData | undefined): { messages: PortalMessage[]; names: PortalNames } {
  const empty: PortalNames = { users: {}, roles: {}, channels: {} };
  if (!data) return { messages: [], names: empty };
  const pages = [...data.pages].reverse();
  return {
    messages: pages.flatMap((p) => p.messages),
    names: pages.reduce((all, p) => mergeNames(all, p.names), empty),
  };
}

export interface MessageRun {
  message: PortalMessage;
  /** Same author as the message before, within 5 minutes, same day: no header. */
  compact: boolean;
  /** First message of a day: the list shows the date before it. */
  newDay: boolean;
}

const RUN_MS = 5 * 60_000;

function authorKey(m: PortalMessage): string {
  return m.author.id ?? `${m.author.kind}:${m.author.name ?? ''}`;
}

function dayOf(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export function groupRuns(messages: readonly PortalMessage[]): MessageRun[] {
  return messages.map((message, i) => {
    const prev = messages[i - 1];
    const newDay = prev === undefined || dayOf(prev.createdAt) !== dayOf(message.createdAt);
    const compact =
      prev !== undefined &&
      !newDay &&
      message.replyTo === null &&
      authorKey(prev) === authorKey(message) &&
      Date.parse(message.createdAt) - Date.parse(prev.createdAt) < RUN_MS;
    return { message, compact, newDay };
  });
}

/**
 * `@Name` of the chosen people into the tokens the server wants: longest name first, whole names only
 * (not after a letter: `mail@Mi` is not a mention). The same name for two different people takes their tokens in
 * order of appearance; the same person twice is replaced everywhere.
 */
export function serializeMentions(text: string, chosen: readonly { label: string; token: string }[]): string {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const byLabel = new Map<string, string[]>();
  for (const { label, token } of chosen) {
    const tokens = byLabel.get(label) ?? [];
    if (!tokens.includes(token)) tokens.push(token);
    byLabel.set(label, tokens);
  }
  let out = text;
  for (const [label, tokens] of [...byLabel].sort((a, b) => b[0].length - a[0].length)) {
    let n = 0;
    out = out.replace(new RegExp(`(?<=^|[\\s(])@${escape(label)}(?=$|[\\s.,:;!?)])`, 'g'), () => {
      const token = tokens[Math.min(n, tokens.length - 1)]!;
      n++;
      return token;
    });
  }
  return out;
}

/** 2000 characters; 1700 in a reply. */
export function textLimit(isReply: boolean): number {
  return isReply ? 1700 : 2000;
}

export function unreadLabel(count: number): string {
  return count > 99 ? '99+' : String(count);
}

export function canEditMessage(message: PortalMessage, meId: string): boolean {
  return message.viaPortal && message.status === 'sent' && message.author.id === meId;
}

/**
 * Like the edit route: only what the person wrote in the portal is theirs; the messages of the others (and what they wrote on
 * Discord) go with Manage Messages, when they are on Discord and the person has no timeout.
 */
export function canDeleteMessage(
  message: PortalMessage,
  meId: string,
  manageMessages: boolean,
  timedOut = false,
): boolean {
  if (message.viaPortal && message.author.id === meId) return true;
  return manageMessages && message.status === 'sent' && !timedOut;
}

export function mentionsMe(message: PortalMessage, meId: string): boolean {
  return message.mentioned.includes(meId);
}
