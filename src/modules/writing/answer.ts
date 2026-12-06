import type { WritingAnswer, WritingTag } from '../../adapters/writing.ts';
import { MAX_TEXT } from '../bridge/payload.ts';
import { splitText } from '../portal/chat/split.ts';

/** The prompt asks for messages up to 1,900 characters: one fits a message of Discord with the fence of /draft. */
export const DRAFT_MESSAGE_MAX = 1900;
export const MAX_DRAFT_MESSAGES = 10;
/** The notes of a request from the portal; /draft takes 4,000, the most a field of a Discord form holds. */
export const MAX_PORTAL_NOTES = 8000;
export const MAX_QUESTIONS = 5;
/** The most characters (UTF-16 units, as the portal counts them) of a question or a change: a reply of /draft fits Discord. */
export const MAX_ANSWER_LINE = 300;
export const MAX_CHANGES = 10;
export const MAX_DRAFT_TITLE = 100;
/** The most tags a post of Discord takes. */
export const MAX_DRAFT_TAGS = 5;

/** What the answer may use: the tags the person may choose, the title the author gave. */
export interface AnswerLimits {
  tags: readonly WritingTag[];
  title: string | null;
}

function lines(list: readonly string[], max: number): string[] {
  return list
    .map((s) => cutText(s.trim(), MAX_ANSWER_LINE))
    .filter((s) => s !== '')
    .slice(0, max);
}

/** The longest start of the text within `max` UTF-16 units, never splitting a character. */
function head(text: string, max: number): string {
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

/** A title within 100 UTF-16 units, as Discord and the portal count it: cut at a word when one ends after half of it. */
export function cutTitle(title: string): string {
  const out = head(title, MAX_DRAFT_TITLE);
  if (out.length === title.length) return title;
  const space = out.lastIndexOf(' ');
  return (space >= MAX_DRAFT_TITLE / 2 ? out.slice(0, space) : out).trimEnd();
}

/** A text within `max` UTF-16 units, the ellipsis included: cut at a word when one ends after half of `max`. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const out = head(text, max - 1);
  const space = out.lastIndexOf(' ');
  return `${(space >= max / 2 ? out.slice(0, space) : out).trimEnd()}…`;
}

/** The messages of a new post: cleaned, the empty ones out, split again above 1,900 characters (the fence of /draft). */
function postMessages(messages: readonly string[]): string[] {
  return messages
    .map((m) => m.trim())
    .filter((m) => m !== '')
    .flatMap((m) => (m.length > DRAFT_MESSAGE_MAX ? splitText(m, DRAFT_MESSAGE_MAX) : [m]));
}

/**
 * The messages of an update, in the places of the messages of the post they replace: an empty one stays (a message
 * of only images has no text), and one is split again only above what a message of Discord holds, as a message of the
 * post may be up to that long.
 */
function updateMessages(messages: readonly string[]): string[] {
  return messages.map((m) => m.trim()).flatMap((m) => (m.length > MAX_TEXT ? splitText(m, MAX_TEXT) : [m]));
}

/**
 * The answer of the model within the rules of a post, or null when it cannot be one: 1 to 10 messages with some text
 * (a new post without empty ones and split again above 1,900 characters, an update with its messages in place), at
 * most 5 questions and 10 changes, each of at most 300 characters; a new post with a title (the model's, else the
 * author's) and only tags the person may choose.
 */
export function checkAnswer(answer: WritingAnswer, limits: AnswerLimits): WritingAnswer | null {
  const messages = answer.kind === 'update' ? updateMessages(answer.messages) : postMessages(answer.messages);
  if (!messages.some((m) => m !== '') || messages.length > MAX_DRAFT_MESSAGES) return null;
  const questions = lines(answer.questions, MAX_QUESTIONS);
  if (answer.kind === 'update') {
    return { kind: 'update', messages, changes: lines(answer.changes, MAX_CHANGES), questions };
  }
  const title = cutTitle(answer.title.trim() || (limits.title ?? '').trim());
  if (title === '') return null;
  const allowed = new Set(limits.tags.map((t) => t.id));
  const tagIds = [...new Set(answer.tagIds)].filter((id) => allowed.has(id)).slice(0, MAX_DRAFT_TAGS);
  return { kind: 'create', title, tagIds, messages, questions };
}
