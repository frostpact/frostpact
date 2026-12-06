import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import type { WritingImage } from '../../../adapters/writing.ts';
import type { IdentityRepo } from '../../../core/identity/identityRepo.ts';
import { encodeId } from '../../../core/interactions/customId.ts';
import { optionalTextValue } from '../../../core/interactions/modalFields.ts';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { InteractionRouter } from '../../../core/interactions/router.ts';
import { SESSION_TTL_MS, type SessionStore } from '../../../core/sessions.ts';
import type { MemberForum } from '../forumAccess.ts';
import { attachmentRefusal, ImageTooBigError, imageOf, MAX_DRAFT_IMAGES } from '../images.ts';
import { englishName, matchLanguage } from '../languages.ts';
import { draftReply, outcomeText } from '../render.ts';
import { writingStrings as s } from '../strings.ts';
import type { WriteOutcome, WritingService } from '../writingService.ts';

export const DRAFT_SESSION = 'writing-draft';
const IMAGE_OPTIONS = ['image1', 'image2', 'image3'] as const;

/**
 * What the command keeps for the form: the forum and the attachments (the form does not carry them). After an answer
 * that did not come, also what was typed, to fill the form again.
 */
interface DraftSession {
  forumId: string;
  images: { url: string; size: number }[];
  notes?: string;
  title?: string;
  language?: string;
}

/** The outcomes where the same text may work a moment later. */
const RETRIABLE: ReadonlySet<WriteOutcome['kind']> = new Set(['busy', 'limited', 'unavailable']);

/** Try again is offered only if the form is still there when the wait ends (a minute to spare). */
const RETRY_WINDOW_SECONDS = SESSION_TTL_MS / 1000 - 60;

export const draftCommands = [
  (() => {
    const b = new SlashCommandBuilder()
      .setName('draft')
      .setDescription(s.commandDescription)
      .addChannelOption((o) =>
        o
          .setName('forum')
          .setDescription(s.forumOption)
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildForum, ChannelType.GuildMedia),
      );
    for (let n = 0; n < MAX_DRAFT_IMAGES; n++) {
      b.addAttachmentOption((o) =>
        o.setName(IMAGE_OPTIONS[n]!).setDescription(s.imageOption).setRequired(false),
      );
    }
    return b.toJSON();
  })(),
];

export function draftModal(
  sessionId: string,
  prefill?: { notes: string; title: string; language: string },
): ModalBuilder {
  const input = (
    id: 'notes' | 'language' | 'title',
    style: TextInputStyle,
    max: number,
    required: boolean,
  ) => {
    const field = new TextInputBuilder()
      .setCustomId(id)
      .setStyle(style)
      .setMaxLength(max)
      .setRequired(required);
    // Discord refuses an empty value.
    const value = prefill?.[id];
    return value ? field.setValue(value) : field;
  };
  return new ModalBuilder()
    .setCustomId(encodeId('writing', 'draft-submit', [sessionId]))
    .setTitle(s.modalTitle)
    .addLabelComponents(
      new LabelBuilder()
        .setLabel(s.notesLabel)
        .setDescription(s.notesHelp)
        .setTextInputComponent(input('notes', TextInputStyle.Paragraph, 4000, true).setMinLength(1)),
      new LabelBuilder()
        .setLabel(s.languageLabel)
        .setDescription(s.languageHelp)
        .setTextInputComponent(input('language', TextInputStyle.Short, 40, false)),
      new LabelBuilder()
        .setLabel(s.titleLabel)
        .setDescription(s.titleHelp)
        .setTextInputComponent(input('title', TextInputStyle.Short, 100, false)),
    );
}

export interface DraftHandlerDeps {
  service: Pick<WritingService, 'write'>;
  sessions: Pick<SessionStore, 'create' | 'get' | 'claim' | 'remove'>;
  identities: Pick<IdentityRepo, 'forDiscord'>;
  /** What the person may do in the forum, now. */
  forum: (userId: string, forumId: string) => Promise<MemberForum | null>;
  download: (url: string) => Promise<Uint8Array>;
  /** PORTAL_PUBLIC_URL with the portal and the chat on; null otherwise (no Open in portal). */
  portalUrl: string | null;
}

/**
 * /draft: the checks that need no wait (the permission, the attachments) answer before the form; the form then
 * writes the draft. The draft is private and stays in the reply: no deletion after 5 minutes, it is meant to be copied.
 */
export function registerDraftHandlers(router: InteractionRouter, d: DraftHandlerDeps): void {
  router.command('draft', async (i) => {
    const forumId = i.options.getChannel('forum', true).id;
    const forum = await d.forum(i.user.id, forumId);
    if (!forum?.createPost) return respond(i, { content: s.cannotPost });
    const attachments = IMAGE_OPTIONS.map((name) => i.options.getAttachment(name)).filter((a) => a !== null);
    for (const [n, a] of attachments.entries()) {
      const why = attachmentRefusal(a, n + 1);
      if (why) return respond(i, { content: why });
    }
    const session: DraftSession = { forumId, images: attachments.map((a) => ({ url: a.url, size: a.size })) };
    const id = await d.sessions.create(i.user.id, DRAFT_SESSION, session);
    await i.showModal(draftModal(id));
  });

  router.component('writing:draft-submit', async (i, [sessionId = '']) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const session = (await d.sessions.claim(sessionId, i.user.id, DRAFT_SESSION)) as DraftSession | null;
    if (!session) return respond(i, { content: s.formExpired });
    // The session held the typed notes of a Try again: it is not needed once the form is sent.
    await d.sessions.remove(sessionId);
    const forum = await d.forum(i.user.id, session.forumId);
    if (!forum?.createPost) return respond(i, { content: s.cannotPost });
    const notes = i.fields.getTextInputValue('notes').trim();
    if (notes === '') return respond(i, { content: s.noNotes });
    const typed = optionalTextValue(i, 'language').trim();
    const matched = typed === '' ? 'en' : matchLanguage(typed);
    const language = matched ?? 'en';
    const title = optionalTextValue(i, 'title').trim();
    const images: WritingImage[] = [];
    for (const [n, image] of session.images.entries()) {
      let bytes: Uint8Array;
      try {
        bytes = await d.download(image.url);
      } catch (err) {
        return respond(i, {
          content: err instanceof ImageTooBigError ? s.imageTooBig(n + 1) : s.imageGone(n + 1),
        });
      }
      const read = imageOf(bytes);
      if (read === 'too_big') return respond(i, { content: s.imageTooBig(n + 1) });
      if (read === 'unsupported') return respond(i, { content: s.imageType(n + 1) });
      images.push(read);
    }
    const outcome = await d.service.write({
      identityId: await d.identities.forDiscord(i.user.id),
      origin: 'draft',
      forumId: session.forumId,
      postId: null,
      language,
      input: {
        kind: 'create',
        language: englishName(language),
        title: title === '' ? null : title,
        tags: forum.tags,
        tagRequired: forum.requireTag,
        notes,
        images,
      },
      current: null,
    });
    if (outcome.kind !== 'written') {
      const waitsTooLong = outcome.kind === 'limited' && outcome.retryAfterSeconds >= RETRY_WINDOW_SECONDS;
      if (!RETRIABLE.has(outcome.kind) || waitsTooLong) {
        return respond(i, { content: outcomeText(outcome) });
      }
      // What was typed (the language as written) waits in a new session for the button.
      const again: DraftSession = {
        forumId: session.forumId,
        images: session.images,
        notes,
        title,
        language: typed,
      };
      const id = await d.sessions.create(i.user.id, DRAFT_SESSION, again);
      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(encodeId('writing', 'draft-retry', [id]))
          .setLabel(s.tryAgain)
          .setStyle(ButtonStyle.Secondary),
      );
      // Not through respond: it deletes private replies after 5 minutes, and the button must outlast the wait.
      await i.editReply({ content: outcomeText(outcome), components: [row], allowedMentions: { parse: [] } });
      return;
    }
    const link =
      forum.linked && d.portalUrl
        ? `${d.portalUrl}/portal/chat/forum/${session.forumId}/new?draft=${outcome.draft.id}`
        : null;
    const reply = draftReply(outcome.draft, forum.tags, link, matched === null);
    await i.editReply({ ...reply.head, allowedMentions: { parse: [] } });
    for (const content of reply.messages) {
      await i.followUp({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
  });

  router.component('writing:draft-retry', async (i, [sessionId = '']) => {
    if (!i.isButton()) return;
    const session = (await d.sessions.get(sessionId, i.user.id, DRAFT_SESSION)) as DraftSession | null;
    if (!session) return respond(i, { content: s.formExpired });
    await i.showModal(
      draftModal(sessionId, {
        notes: session.notes ?? '',
        title: session.title ?? '',
        language: session.language ?? '',
      }),
    );
  });
}
