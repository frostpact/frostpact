import { ERROR_KEYS } from '../../../core/errorKeys.ts';
import { UserFacingError } from '../../../core/errors.ts';
import { mention, type IdentityId } from '../../../core/identity/types.ts';
import { forumAbilities } from '../../../core/discordPermissions.ts';
import { ApiError } from '../../../core/web/errors.ts';
import { RateLimiter } from '../../../core/web/security.ts';
import { viewerOf, type PortalPlace, type Viewer } from '../../bridge/access.ts';
import { DiscordUnavailableError } from '../../bridge/errors.ts';
import { isForumPost } from '../../bridge/kinds.ts';
import {
  MAX_REPLY_TEXT,
  MAX_TEXT,
  allowedMentionsFor,
  messageLink,
  replyPrefix,
  webhookUsername,
} from '../../bridge/payload.ts';
import { NotApprovedError, type BridgeMessageRow, type PortalChannelRow } from '../../bridge/repo.ts';
import type { BridgeServices } from '../../bridge/services.ts';
import { bridgeStrings } from '../../bridge/strings.ts';
import type { PortalAuthor, SendMessageBody } from '../api/types.ts';
import type { PortalPerson } from '../auth/portalAuth.ts';
import type { PortalDeps } from '../deps.ts';
import { activeTimeout, assertCanWrite } from '../silence.ts';
import { portalStrings } from '../strings.ts';
import { keptMentions, resolveMentions, type MentionContext } from './mentions.ts';
import type { ChatNames } from './names.ts';
import { rowIdOf } from './ids.ts';
import { slowmodeError, slowmodeWait } from './slowmode.ts';

export interface WriterDeps {
  deps: PortalDeps;
  bridge: BridgeServices;
  names: ChatNames;
}

interface ReplyTarget {
  row: BridgeMessageRow;
  author: PortalAuthor;
}

/**
 * The people a message mentions, and the author of the message it answers: the evidence of the chat and
 * the push of a reply, also from the portal to the portal. Never the writer.
 */
export function withReplied(
  mentioned: readonly IdentityId[],
  replied: IdentityId | null,
  writer: IdentityId,
): IdentityId[] {
  const out = new Set(mentioned);
  if (replied !== null && replied !== writer) out.add(replied);
  return [...out];
}

const forbidden = () => new ApiError(403, 'forbidden', portalStrings.forbidden);

/** A person writes, edits, deletes and sends again in the chat, within what Discord would allow. */
export class ChatWriter {
  private readonly d: WriterDeps;
  private readonly perPerson: RateLimiter;

  constructor(d: WriterDeps) {
    this.d = d;
    this.perPerson = new RateLimiter(d.deps.messagesPerTenSeconds ?? 5, 10_000, () => d.deps.now().getTime());
  }

  /**
   * The slow mode of the posts of a forum, as on Discord: from the last message of the person in the post. Who manages
   * messages or the channel, and an Administrator, are not slowed. Only a new message: Retry sends one already counted.
   */
  private async replySlowmode(
    viewer: Viewer,
    post: PortalChannelRow & { parentId: string },
    now: Date,
  ): Promise<void> {
    const { bridge, deps } = this.d;
    const seconds = deps.gateway().forumInfo(post.parentId)?.replySlowmode ?? 0;
    if (seconds <= 0 || viewer.administrator) return;
    const view = await deps.gateway().permissionView();
    const forum = view.channels.get(post.parentId);
    if (forum && forumAbilities(bridge.access.permissions(view, viewer, forum)).slowmodeExempt) return;
    const wait = slowmodeWait(
      await bridge.repo.lastMessageAt(post.channelId, viewer.identityId),
      seconds,
      now,
    );
    if (wait > 0) throw slowmodeError(wait);
  }

  /** A channel the person sees and may write in now: the permission of Discord, the silence, the timeout. */
  private async writable(viewer: Viewer, channelId: string): Promise<PortalPlace> {
    const place = await this.d.bridge.access.inChannel(viewer, channelId);
    if (!place?.can.write) throw forbidden();
    await assertCanWrite(this.d.deps.db, viewer, this.d.deps.now());
    return place;
  }

  /** Also for the posts of a forum (PostWriter): the forum is the place of the mentions of a new post. */
  async mentionContext(channelId: string): Promise<MentionContext> {
    const { deps, bridge, names } = this.d;
    return {
      view: await deps.gateway().permissionView(),
      channelId,
      access: bridge.access,
      identities: deps.identities,
      members: deps.members,
      names,
      allianceRoles: await deps.allianceRoles(),
    };
  }

  /** What Discord shows as the name of the author: the server name, else the nickname of the main account. */
  async authorName(who: PortalPerson): Promise<string> {
    if (who.info) return who.info.displayName;
    return (await this.d.deps.members.mainAccount(who.person.id))?.nickname ?? portalStrings.portalMember;
  }

  private async replyRow(id: number | null, channelId: string): Promise<ReplyTarget | null> {
    if (id === null) return null;
    const row = await this.d.bridge.repo.message(id);
    if (!row || row.channelId !== channelId || row.status !== 'sent' || row.discordMessageId === null) {
      return null;
    }
    const view = await this.d.deps.gateway().permissionView();
    const { authors } = await this.d.names.of([row], view);
    const author = authors.get(row.id);
    return author ? { row, author } : null;
  }

  private async replyTarget(channelId: string, id: number | null): Promise<ReplyTarget> {
    const found = await this.replyRow(id, channelId);
    if (!found) throw new UserFacingError(portalStrings.replyGone, { key: ERROR_KEYS.chatReplyGone });
    return found;
  }

  private prefix(channelId: string, reply: ReplyTarget | null): string {
    if (!reply) return '';
    return replyPrefix({
      authorName: reply.author.name ?? portalStrings.formerMember,
      content: reply.row.content,
      link: messageLink(this.d.deps.guildId, channelId, reply.row.discordMessageId ?? ''),
    });
  }

  private checkLength(content: string, max: number): void {
    if (content.length > max) {
      throw new UserFacingError(portalStrings.tooLong(max), { key: ERROR_KEYS.chatTooLong, params: { max } });
    }
  }

  /** One place of the limit of the person: 429 with the seconds to wait, once the checks of the text passed. */
  private take(viewer: Viewer): void {
    const taken = this.perPerson.take(viewer.identityId);
    if (!taken.ok) {
      throw new ApiError(429, 'rate_limited', portalStrings.slowDown, { retryAfter: taken.retryAfter });
    }
  }

  /** Discord did not answer: a 503 the portal shows as "try again". */
  private async guard<T>(call: Promise<T>): Promise<T> {
    try {
      return await call;
    } catch (err) {
      if (err instanceof DiscordUnavailableError) {
        throw new ApiError(503, 'discord_unavailable', portalStrings.discordUnavailable);
      }
      throw err;
    }
  }

  async send(who: PortalPerson, channelId: string, body: SendMessageBody): Promise<BridgeMessageRow> {
    const { bridge, deps } = this.d;
    const viewer = viewerOf(who);
    const place = await this.writable(viewer, channelId);
    const content = body.content.trimEnd();
    const uploadIds = body.uploadIds ?? [];
    if (content.trim() === '' && uploadIds.length === 0) {
      throw new UserFacingError(portalStrings.empty, { key: ERROR_KEYS.chatEmpty });
    }
    if (uploadIds.length > 0 && !place.can.attach) throw forbidden();
    const reply =
      body.replyToId === undefined ? null : await this.replyTarget(channelId, rowIdOf(body.replyToId));
    this.checkLength(content, reply ? MAX_REPLY_TEXT : MAX_TEXT);
    const now = deps.now();
    if (isForumPost(place.link)) await this.replySlowmode(viewer, place.link, now);
    await bridge.uploads.check(viewer.identityId, uploadIds, now);
    this.take(viewer);
    const resolved = await resolveMentions(content, await this.mentionContext(channelId));
    try {
      return await bridge.outbox.send(
        {
          approvedOnly: true,
          channelId,
          authorIdentityId: viewer.identityId,
          content: resolved.content,
          replyToId: reply?.row.id ?? null,
          mentionedIdentityIds: withReplied(
            resolved.mentioned,
            reply?.row.authorIdentityId ?? null,
            viewer.identityId,
          ),
          createdAt: now,
        },
        {
          username: webhookUsername(await this.authorName(who)),
          prefix: this.prefix(channelId, reply),
          allowedMentions: allowedMentionsFor(resolved.content, {
            users: resolved.users,
            mentionEveryone: place.can.mentionEveryone,
          }),
        },
        async (row) => {
          if (!(await bridge.uploads.claim(viewer.identityId, uploadIds, row.id))) {
            throw new UserFacingError(bridgeStrings.uploadGone, { key: ERROR_KEYS.chatUploadGone });
          }
        },
      );
    } catch (err) {
      // Delete my data ran between the sign-in of this request and the insert: nothing was written.
      if (err instanceof NotApprovedError) throw new ApiError(403, 'forbidden', portalStrings.onlyMembers);
      throw err;
    }
  }

  /** One own row of the portal; anything else, or a row that is not there, is the same 403. */
  private async ownRow(who: PortalPerson, messageId: string): Promise<BridgeMessageRow> {
    const id = rowIdOf(messageId);
    const row = id === null ? null : await this.d.bridge.repo.message(id);
    if (!row || !row.viaPortal || row.authorIdentityId !== who.person.id) throw forbidden();
    return row;
  }

  async edit(who: PortalPerson, messageId: string, text: string): Promise<BridgeMessageRow> {
    const viewer = viewerOf(who);
    const row = await this.ownRow(who, messageId);
    if (row.status !== 'sent') throw forbidden();
    const place = await this.writable(viewer, row.channelId);
    const content = text.trimEnd();
    if (content.trim() === '') throw new UserFacingError(portalStrings.empty, { key: ERROR_KEYS.chatEmpty });
    this.checkLength(content, row.replyToId === null ? MAX_TEXT : MAX_REPLY_TEXT);
    this.take(viewer);
    return this.rewrite(viewer, place, row, content);
  }

  /** The new text of an own message on Discord: its mentions, kept and new, as an edit of the person resolves them. */
  private async rewrite(
    viewer: Viewer,
    place: PortalPlace,
    row: BridgeMessageRow,
    content: string,
  ): Promise<BridgeMessageRow> {
    const { bridge } = this.d;
    const ctx = await this.mentionContext(row.channelId);
    const resolved = await resolveMentions(content, ctx);
    const kept = await keptMentions(content, row.mentionedIdentityIds, ctx);
    const reply = await this.replyRow(row.replyToId, row.channelId);
    const mentioned = withReplied(
      [...new Set([...kept, ...resolved.mentioned])],
      reply?.row.authorIdentityId ?? null,
      viewer.identityId,
    );
    return this.guard(
      bridge.outbox.edit(row.id, resolved.content, mentioned, {
        prefix: this.prefix(row.channelId, reply),
        allowedMentions: allowedMentionsFor(resolved.content, {
          users: resolved.users,
          mentionEveryone: place.can.mentionEveryone,
        }),
      }),
    );
  }

  /**
   * Save of an update of the writing help: the messages of the body of a post (own, from the portal, checked by the
   * caller) become `messages`: a changed one is edited, a new one goes at the end, one too many at the end is deleted.
   * One action of the person: no limit per message and no slow mode. A failure halfway stops there (`incomplete`); what
   * was written stays.
   */
  async applyUpdate(
    who: PortalPerson,
    postId: string,
    rows: readonly BridgeMessageRow[],
    messages: readonly string[],
  ): Promise<{ incomplete: boolean }> {
    const { bridge, deps } = this.d;
    const viewer = viewerOf(who);
    const place = await this.writable(viewer, postId);
    try {
      // Read once, for the first message added, and kept for the others.
      let username: string | null = null;
      let ctx: MentionContext | null = null;
      for (const [i, text] of messages.entries()) {
        const content = text.trimEnd();
        const row = rows[i];
        if (row) {
          if (row.content.trimEnd() !== content) await this.rewrite(viewer, place, row, content);
          continue;
        }
        username ??= webhookUsername(await this.authorName(who));
        ctx ??= await this.mentionContext(postId);
        const resolved = await resolveMentions(content, ctx);
        await bridge.outbox.send(
          {
            approvedOnly: true,
            channelId: postId,
            authorIdentityId: viewer.identityId,
            content: resolved.content,
            replyToId: null,
            mentionedIdentityIds: resolved.mentioned,
            createdAt: deps.now(),
          },
          {
            username,
            prefix: '',
            allowedMentions: allowedMentionsFor(resolved.content, {
              users: resolved.users,
              mentionEveryone: place.can.mentionEveryone,
            }),
          },
        );
      }
      for (const row of rows.slice(messages.length).reverse()) await this.guard(bridge.outbox.remove(row.id));
      return { incomplete: false };
    } catch (err) {
      deps.logger.error({ err, postId }, 'portal: an update of a post stopped halfway');
      return { incomplete: true };
    }
  }

  async remove(who: PortalPerson, messageId: string): Promise<void> {
    const { bridge, deps } = this.d;
    const viewer = viewerOf(who);
    const id = rowIdOf(messageId);
    const row = id === null ? null : await bridge.repo.message(id);
    const place = row ? await bridge.access.inChannel(viewer, row.channelId) : null;
    if (!row || !place) throw forbidden();
    const own = row.viaPortal && row.authorIdentityId === viewer.identityId;
    // A message of someone else goes only with Manage Messages, and it must be on Discord (nothing else is visible).
    const moderates =
      place.can.manageMessages && row.status === 'sent' && activeTimeout(viewer, deps.now()) === null;
    if (!own && !moderates) throw forbidden();
    const gone = await this.guard(bridge.outbox.remove(row.id));
    if (own || !gone) return;
    await deps.audit.record({
      actorId: viewer.identityId,
      action: 'chat.delete',
      target: await this.authorText(gone),
      details: { channel: `<#${gone.channelId}>` },
      allianceId: null,
    });
  }

  /** The author of a message as an audit row names them: a mention, or the plain name of a webhook. */
  private async authorText(row: BridgeMessageRow): Promise<string> {
    if (row.viaPortal && row.authorIdentityId !== null) {
      const person = await this.d.deps.identities.person(row.authorIdentityId);
      return person ? mention(person) : `<portal:${row.authorIdentityId}>`;
    }
    if (row.authorDiscordId !== null) return `<@${row.authorDiscordId}>`;
    return row.authorName ?? portalStrings.webhook;
  }

  async retry(who: PortalPerson, messageId: string): Promise<BridgeMessageRow> {
    const { bridge } = this.d;
    const viewer = viewerOf(who);
    const row = await this.ownRow(who, messageId);
    const place = await this.writable(viewer, row.channelId);
    if (row.status !== 'failed') {
      throw new UserFacingError(bridgeStrings.notFailed, { key: ERROR_KEYS.chatNotFailed });
    }
    if ((await bridge.uploads.count(row.id)) > 0 && !place.can.attach) throw forbidden();
    this.take(viewer);
    // The text kept already has `<@id>` for the people it pings: those are looked at again, nothing else changes.
    const resolved = await resolveMentions(row.content, await this.mentionContext(row.channelId));
    const reply = await this.replyRow(row.replyToId, row.channelId);
    return this.guard(
      bridge.outbox.retry(row.id, {
        username: webhookUsername(await this.authorName(who)),
        prefix: this.prefix(row.channelId, reply),
        allowedMentions: allowedMentionsFor(row.content, {
          users: resolved.users,
          mentionEveryone: place.can.mentionEveryone,
        }),
      }),
    );
  }
}
