import { createECDH } from 'node:crypto';
import { z } from 'zod';
import { LINK_CODE_SHAPE } from '../../../core/web/loginLinks.ts';
import { fold } from '../chat/fold.ts';
import { MAX_RSVP_OPTIONS } from '../../events/presets.ts';
import { MAX_POST_TAGS, MAX_POST_TEXT, MAX_POST_TITLE } from '../../bridge/payload.ts';
import { MAX_IMAGES } from '../../bridge/uploads.ts';
import { membersStrings } from '../../members/strings.ts';
import { MAX_PORTAL_NOTES } from '../../writing/answer.ts';
import { MAX_PORTAL_IMAGES } from '../../writing/images.ts';
import type { PortalChoice, PortalLanguage } from './types.ts';

/** Every language of the portal. */
const portalLanguage = z.enum([
  'en',
  'ru',
  'tr',
  'zh-CN',
  'de',
  'fr',
  'es',
  'pt-BR',
  'it',
]) satisfies z.ZodType<PortalLanguage>;

/** POST /api/portal/link: the code of the personal link (43 characters of base64url, 32 bytes). */
export const portalLinkBody = z.object({ code: z.string().regex(LINK_CODE_SHAPE) }).strict();

/** POST /api/portal/logout: no fields; anything else is refused. */
export const portalLogoutBody = z.object({}).strict();

const allianceId = z.string().regex(/^\d{1,9}$/);
const fid = z.string().regex(/^\d{6,12}$/, membersStrings.invalidFid);

/** The alliance and the Player ID. */
export const registerLookupBody = z.object({ allianceId, fid }).strict();

/** What the person confirmed or typed: the same shape as `PortalChoice` of the API, checked by the compiler. */
const portalChoice = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('found') }).strict(),
  z
    .object({
      kind: z.literal('manual'),
      nickname: z.string().min(1).max(32),
      furnace: z.string().max(16),
    })
    .strict(),
]) satisfies z.ZodType<PortalChoice>;

/** The alliance, the Player ID and the data the person confirmed or typed. */
export const registerBody = z
  .object({
    allianceId,
    fid,
    choice: portalChoice,
  })
  .strict();

/** POST /api/portal/link-requests/:id: the member confirms or denies the Discord account. */
export const linkAnswerBody = z.object({ answer: z.enum(['confirm', 'deny']) }).strict();

/** The language and the pushes of each type; at least one of the two. */
export const prefsBody = z
  .object({
    language: portalLanguage.optional(),
    push: z
      .object({ mention: z.boolean(), event: z.boolean(), ticket: z.boolean(), staff: z.boolean() })
      .partial()
      .strict()
      .optional(),
  })
  .strict()
  .refine((b) => b.language !== undefined || (b.push !== undefined && Object.keys(b.push).length > 0), {
    message: 'Nothing to change.',
  });

/** Delete my data needs the word. */
export const deleteMeBody = z.object({ confirm: z.literal('DELETE') }).strict();

/** Add a farm by Player ID. */
export const addFarmBody = z.object({ fid }).strict();

/** Add a farm whose data the person types. */
export const addFarmManualBody = z
  .object({ fid, nickname: z.string().min(1).max(32), state: z.string().max(16) })
  .strict();

/** Gift codes on or off for one account. */
export const giftcodesBody = z.object({ on: z.boolean() }).strict();

// 1 to 20 digits: a snowflake has 17 to 20, and the fake server of the tests numbers its channels from 1000.
const snowflake = z.string().regex(/^\d{1,20}$/);
const rowId = z.string().regex(/^\d{1,18}$/);

/** The length of a text is checked by the service (422 with the limit); the schema only keeps a body from being huge. */
const BODY_MAX = 8000;

/** The channel a tab shows, or null when it shows none. */
export const watchingBody = z.object({ channelId: snowflake.nullable() }).strict();

/** The channel in the path. */
export const channelParam = z.object({ id: snowflake });
/** The message in the path. */
export const messageParam = z.object({ id: rowId });
/** The page of messages. */
export const pageQuery = z.object({
  before: rowId.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(50),
});
/** A message of the chat. */
export const sendBody = z
  .object({
    content: z.string().max(BODY_MAX),
    replyToId: rowId.optional(),
    uploadIds: z.array(z.string().uuid()).max(MAX_IMAGES).optional(),
  })
  .strict();
/** A new post; the length of the text in characters is checked by the writer (a 422 with the limit). */
export const createPostBody = z
  .object({
    title: z.string().trim().min(1).max(MAX_POST_TITLE),
    tags: z.array(snowflake).max(MAX_POST_TAGS),
    content: z.string().max(MAX_POST_TEXT * 2),
    uploadIds: z.array(z.string().uuid()).max(MAX_IMAGES).optional(),
    draftId: z.string().uuid().optional(),
  })
  .strict();
/** The new text. */
export const editBody = z.object({ content: z.string().max(BODY_MAX) }).strict();

/** The language to translate into, used when the person has not chosen one in their profile. */
export const translateBody = z.object({ language: portalLanguage }).strict();
/** The last message the person has read. */
export const readBody = z.object({ lastReadId: rowId }).strict();
/** A channel muted or not. */
export const muteBody = z.object({ muted: z.boolean() }).strict();
/** The text after the @; empty gives the first names in order. */
export const mentionsQuery = z.object({ q: z.string().max(32).default('') });

/** A forum in the path. */
export const forumParam = z.object({ id: snowflake });
/** A post of a forum in the path. */
export const forumPostParam = z.object({ id: snowflake, postId: snowflake });
/**
 * The page of the posts of a forum: the order (left out, the forum's), up to 20 tags (a forum has 20 at most; a post
 * with any of them), a text, the cursor of the page before (checked by the reader) and the size.
 */
export const forumPostsQuery = z.object({
  sort: z.enum(['activity', 'created']).optional(),
  tags: z
    .string()
    .regex(/^\d{1,20}(,\d{1,20}){0,19}$/)
    .optional(),
  // No control characters: a NUL does not reach Postgres text.
  q: z
    .string()
    .max(100)
    .regex(/^[^\u0000-\u001f\u007f]*$/)
    .optional(),
  cursor: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});

/** GET /api/portal/people: 2 to 32 characters. */
export const peopleQuery = z.object({
  // Two combining accents pass the length and fold to nothing, which would match everyone.
  q: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .refine((q) => fold(q).length >= 2),
});

/** The person in the path. */
export const personParam = z.object({ id: z.string().uuid() });

/** The ticket in the path. */
export const ticketParam = z.object({ id: z.string().regex(/^\d{1,9}$/) });

/** Only support and report; the lengths are checked by the service (422 with the limit). */
export const openTicketBody = z.discriminatedUnion('type', [
  z
    .object({ type: z.literal('support'), topic: z.string().max(400), description: z.string().max(4000) })
    .strict(),
  z
    .object({ type: z.literal('report'), person: z.string().min(1).max(200), what: z.string().max(4000) })
    .strict(),
]);
/** The reason, checked by the service (not empty, at most its limit). */
export const closeTicketBody = z.object({ reason: z.string().max(2000) }).strict();
/** A token of the people search. */
export const addTicketUserBody = z.object({ person: z.string().min(1).max(200) }).strict();

const suggestionStatus = z.enum(['open', 'under_review', 'accepted', 'rejected', 'done']);
const smallId = z.string().regex(/^\d{1,9}$/);
/** The filters and the page; the alliance must also be active (checked by the service). */
export const suggestionsQuery = z.object({
  status: suggestionStatus.optional(),
  alliance: smallId.optional(),
  before: smallId.optional(),
});
/** The suggestion in the path. */
export const suggestionParam = z.object({ id: smallId });
/** The lengths are checked by the service (422 with the limit): the schema keeps the body small. */
export const suggestionBody = z
  .object({ title: z.string().max(400), description: z.string().max(8000), anonymous: z.boolean() })
  .strict();
/** 1, -1, or null to take it away (a 2 or a string is a 400, never the CHECK of the table). */
export const voteBody = z.object({ value: z.union([z.literal(1), z.literal(-1), z.null()]) }).strict();
export const suggestionStatusBody = z
  .object({ status: suggestionStatus, reason: z.string().max(2000) })
  .strict();

/** The silence route, and the panel: a duration of the menu, or null to lift the silence, and the reason (not empty with a duration). */
export const silenceBody = z
  .object({
    minutes: z.union([z.literal(10), z.literal(60), z.literal(1440), z.literal(10080)]).nullable(),
    reason: z.string().trim().max(200),
  })
  .strict()
  .refine((b) => b.minutes === null || b.reason.length > 0, { path: ['reason'], message: 'Write a reason.' });

export const occurrenceParam = z.object({ id: z.string().regex(/^\d{1,9}$/) });

/** The index of the answer in the options of the announcement. */
export const rsvpBody = z
  .object({
    option: z
      .number()
      .int()
      .min(0)
      .max(MAX_RSVP_OPTIONS - 1),
  })
  .strict();

/** The language of the fixed parts when the person has no profile language. */
export const calendarResetBody = z.object({ language: portalLanguage }).strict();

const base64url = (bytes: number) =>
  z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .refine((v) => Buffer.from(v, 'base64url').length === bytes, `must be ${bytes} bytes of base64url`);

/** Whether the bytes are a point of the curve P-256: a point off the curve would make every send fail. */
function isP256Point(base64: string): boolean {
  const point = Buffer.from(base64, 'base64url');
  if (point.length !== 65 || point[0] !== 4) return false;
  try {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    ecdh.computeSecret(point);
    return true;
  } catch {
    return false;
  }
}

/** What PushManager gave; only the endpoint and the keys, the host is checked by PushService. */
export const pushSubscriptionBody = z
  .object({
    endpoint: z.string().url().max(1024),
    keys: z
      .object({
        p256dh: base64url(65).refine(isP256Point, 'must be a point of the curve P-256'),
        auth: base64url(16),
      })
      .strict(),
    language: portalLanguage,
  })
  .strict();
export const pushEndpointBody = z.object({ endpoint: z.string().url().max(1024) }).strict();

/** The newest notification the page showed (ids are bigserial read as numbers: a safe positive integer). */
export const notificationsReadBody = z
  .object({
    upTo: z
      .string()
      .regex(/^[1-9]\d{0,15}$/)
      .refine((v) => Number.isSafeInteger(Number(v)), 'too large'),
  })
  .strict();

/** Where the panel opens; `home` is the overview. */
export const staffHandoffBody = z.object({ to: z.enum(['home', 'requests']).optional() }).strict();

/** The changes of a post: one at least. */
export const changePostBody = z
  .object({
    title: z.string().trim().min(1).max(MAX_POST_TITLE).optional(),
    tags: z.array(snowflake).max(MAX_POST_TAGS).optional(),
    archived: z.boolean().optional(),
    pinned: z.boolean().optional(),
    locked: z.boolean().optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to change.' });
/** A post or a forum followed or not. */
export const followBody = z.object({ followed: z.boolean() }).strict();

const draftRequest = {
  notes: z.string().trim().min(1).max(MAX_PORTAL_NOTES),
  language: portalLanguage,
  uploadIds: z.array(z.string().uuid()).max(MAX_PORTAL_IMAGES).optional(),
};

/** A request to the writing help: a new post of a forum, or an update of a post. */
export const writingDraftBody = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('create'),
      forumId: snowflake,
      title: z.string().trim().max(MAX_POST_TITLE).optional(),
      ...draftRequest,
    })
    .strict(),
  z.object({ kind: z.literal('update'), forumId: snowflake, postId: snowflake, ...draftRequest }).strict(),
]);

/** A draft in the path; an id that is not a uuid reads as an expired draft. */
export const draftParam = z.object({ id: z.string().min(1).max(64) });
