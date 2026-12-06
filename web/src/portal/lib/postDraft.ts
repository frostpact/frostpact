import type { PortalForum, PortalForumTag } from '@api/portal';

/** As the server (MAX_POST_TITLE, MAX_POST_TAGS, MAX_POST_TEXT, MAX_TEXT of src/modules/bridge/payload.ts). */
export const MAX_POST_TITLE = 100;
export const MAX_POST_TAGS = 5;
const MAX_POST_TEXT = 10_000;
const MAX_MESSAGE = 2000;

export interface PostDraft {
  title: string;
  tags: string[];
  text: string;
  /** The people chosen with `@` in the text, each with the token the server resolves. */
  mentions: { label: string; token: string }[];
}

const EMPTY: PostDraft = { title: '', tags: [], text: '', mentions: [] };
const draftKey = (forumId: string) => `portal-new-post:${forumId}`;

/** The draft of a new post in a forum, kept in this browser; empty without one, or when the storage is blocked. */
export function readPostDraft(forumId: string): PostDraft {
  try {
    const raw = localStorage.getItem(draftKey(forumId));
    if (raw === null) return EMPTY;
    const v = JSON.parse(raw) as Partial<Record<keyof PostDraft, unknown>>;
    if (typeof v.title !== 'string' || typeof v.text !== 'string' || !Array.isArray(v.tags)) return EMPTY;
    const mentions = Array.isArray(v.mentions)
      ? v.mentions.filter(
          (m): m is { label: string; token: string } =>
            typeof m === 'object' &&
            m !== null &&
            typeof (m as { label?: unknown }).label === 'string' &&
            typeof (m as { token?: unknown }).token === 'string',
        )
      : [];
    return {
      title: v.title,
      text: v.text,
      tags: v.tags.filter((t): t is string => typeof t === 'string'),
      mentions: mentions.map((m) => ({ label: m.label, token: m.token })),
    };
  } catch {
    return EMPTY;
  }
}

export function savePostDraft(forumId: string, draft: PostDraft): void {
  try {
    localStorage.setItem(draftKey(forumId), JSON.stringify(draft));
  } catch {
    // Storage blocked: the draft lasts while the page is open.
  }
}

export function clearPostDraft(forumId: string): void {
  try {
    localStorage.removeItem(draftKey(forumId));
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/** The tags a person may put on a new post: the moderated ones only for who moderates. */
export function choosableTags(forum: Pick<PortalForum, 'tags' | 'can'>): PortalForumTag[] {
  return forum.tags.filter((t) => !t.moderated || forum.can.moderate);
}

/** The tags of a draft the person may still choose: one deleted on Discord, or a moderated one after losing the role, goes. */
export function validTags(forum: Pick<PortalForum, 'tags' | 'can'>, ids: readonly string[]): string[] {
  const offered = new Set(choosableTags(forum).map((t) => t.id));
  return ids.filter((id) => offered.has(id));
}

/** A text of more than one message needs the writing in the posts (Send Messages in Threads), as on Discord. */
export function postTextLimit(forum: Pick<PortalForum, 'can'>): number {
  return forum.can.write ? MAX_POST_TEXT : MAX_MESSAGE;
}

/**
 * How many messages of Discord a text becomes: the server cuts at the paragraphs, then the lines, the sentences, the
 * words (splitText); this counts the same way, for the line under the box.
 */
export function messageCount(text: string): number {
  return split(text.trim(), 0).length;
}

const LEVELS: readonly { sep: RegExp; joiner: string }[] = [
  { sep: /\n(?:[^\S\n]*\n)+/, joiner: '\n\n' },
  { sep: /\n/, joiner: '\n' },
  { sep: /(?<=[.!?…])\s+/, joiner: ' ' },
  { sep: /\s+/, joiner: ' ' },
];

function split(text: string, level: number): string[] {
  if (text === '') return [];
  if (text.length <= MAX_MESSAGE) return [text];
  const cut = LEVELS[level];
  if (cut === undefined) return hardCut(text);
  const out: string[] = [];
  let current = '';
  for (const raw of text.split(cut.sep)) {
    const part = level <= 1 ? raw.replace(/^\n+|\s+$/g, '') : raw.trim();
    if (part === '') continue;
    const joined = current === '' ? part : `${current}${cut.joiner}${part}`;
    if (joined.length <= MAX_MESSAGE) {
      current = joined;
      continue;
    }
    if (current !== '') out.push(current);
    if (part.length <= MAX_MESSAGE) {
      current = part;
      continue;
    }
    const pieces = split(part, level + 1);
    current = pieces.pop() ?? '';
    out.push(...pieces);
  }
  if (current !== '') out.push(current);
  return out;
}

/** As the server: anywhere, but never inside a character (a surrogate pair stays whole). */
function hardCut(text: string): string[] {
  const out: string[] = [];
  let current = '';
  for (const char of text) {
    if (current.length + char.length > MAX_MESSAGE) {
      out.push(current);
      current = '';
    }
    current += char;
  }
  if (current !== '') out.push(current);
  return out;
}

/**
 * A new post can go: a title (up to 100), a text within the limit or an image, an open tag where the forum asks for
 * one (the webhook makes the post), at most 5 tags, and no image still uploading.
 */
export function postReady(
  draft: PostDraft,
  forum: Pick<PortalForum, 'tags' | 'requireTag' | 'can'>,
  images: { ready: number; uploading: boolean },
): boolean {
  const title = draft.title.trim();
  const text = draft.text.trim();
  const open = draft.tags.filter((id) => forum.tags.some((t) => t.id === id && !t.moderated));
  return (
    title !== '' &&
    title.length <= MAX_POST_TITLE &&
    text.length <= postTextLimit(forum) &&
    (text !== '' || images.ready > 0) &&
    !images.uploading &&
    draft.tags.length <= MAX_POST_TAGS &&
    (!forum.requireTag || open.length > 0)
  );
}

/** The notes and the screenshots of the writing help, as the server takes them. */
export const MAX_WRITING_NOTES = 8000;
export const MAX_WRITING_IMAGES = 5;
/** 3.75 MiB: 5 MiB once in base64, the most the assistant takes for one image. */
export const MAX_WRITING_IMAGE_BYTES = 3_932_160;

/** The messages of a draft as one text of the form: Post splits it again at the paragraphs. */
export function draftText(messages: readonly string[]): string {
  return messages.join('\n\n');
}
